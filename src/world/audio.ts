/**
 * Procedural Web Audio tactical flight synthesizer for Mach Horizon.
 * Zero external audio assets — pure synthesized turbine roar, afterburner ignition thump,
 * airframe wind buffet, dual-harmonic Sidewinder IR seeker growl, RWR warning beep,
 * Mach 1 sonic boom, rotary cannon brrrt, flares, and sub-bass explosions.
 */

export class FlightAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private jetFilter: BiquadFilterNode | null = null;
  private jetGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private lockOsc: OscillatorNode | null = null;
  private lockOsc2: OscillatorNode | null = null;
  private lockGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private initialized = false;
  private lastMachBang = 0;
  private lastRwrBeep = 0;
  private lastBurnerThump = 0;

  public unlock() {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.34;
      master.connect(ctx.destination);
      this.masterGain = master;

      // White noise buffer reused across turbine, wind, explosions, missiles & cannon
      const sampleRate = ctx.sampleRate;
      const len = sampleRate * 2;
      const buf = ctx.createBuffer(1, len, sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = buf;

      // 1. Continuous jet turbine roar
      const jetNoise = ctx.createBufferSource();
      jetNoise.buffer = buf;
      jetNoise.loop = true;

      const jetFilter = ctx.createBiquadFilter();
      jetFilter.type = 'bandpass';
      jetFilter.frequency.value = 320;
      jetFilter.Q.value = 0.72;

      const jetGain = ctx.createGain();
      jetGain.gain.value = 0.0;

      jetNoise.connect(jetFilter);
      jetFilter.connect(jetGain);
      jetGain.connect(master);
      jetNoise.start();

      this.jetFilter = jetFilter;
      this.jetGain = jetGain;

      // 2. Airframe wind rush / high-G buffet layer
      const windNoise = ctx.createBufferSource();
      windNoise.buffer = buf;
      windNoise.loop = true;

      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'bandpass';
      windFilter.frequency.value = 950;
      windFilter.Q.value = 1.1;

      const windGain = ctx.createGain();
      windGain.gain.value = 0.0;

      windNoise.connect(windFilter);
      windFilter.connect(windGain);
      windGain.connect(master);
      windNoise.start();

      this.windFilter = windFilter;
      this.windGain = windGain;

      // 3. Dual-harmonic Sidewinder IR seeker growl / lock tone
      const lockOsc = ctx.createOscillator();
      lockOsc.type = 'sawtooth';
      lockOsc.frequency.value = 460;

      const lockOsc2 = ctx.createOscillator();
      lockOsc2.type = 'triangle';
      lockOsc2.frequency.value = 515;

      const lockFilter = ctx.createBiquadFilter();
      lockFilter.type = 'bandpass';
      lockFilter.frequency.value = 1180;
      lockFilter.Q.value = 1.6;

      const lockGain = ctx.createGain();
      lockGain.gain.value = 0;

      lockOsc.connect(lockFilter);
      lockOsc2.connect(lockFilter);
      lockFilter.connect(lockGain);
      lockGain.connect(master);
      lockOsc.start();
      lockOsc2.start();

      this.lockOsc = lockOsc;
      this.lockOsc2 = lockOsc2;
      this.lockGain = lockGain;

      this.initialized = true;
    } catch {
      // Audio unavailable in restricted headless contexts
    }
  }

  public setMuted(muted: boolean) {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.34, this.ctx.currentTime, 0.04);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public updateContinuous(
    active: boolean,
    throttle: number,
    mach: number,
    lockProgress: number,
    gForce = 1.0,
    incomingThreat = false,
  ) {
    if (
      !this.ctx ||
      !this.jetGain ||
      !this.jetFilter ||
      !this.windGain ||
      !this.windFilter ||
      !this.lockGain ||
      !this.lockOsc ||
      !this.lockOsc2
    ) {
      return;
    }
    const t = this.ctx.currentTime;

    if (!active) {
      this.jetGain.gain.setTargetAtTime(0, t, 0.08);
      this.windGain.gain.setTargetAtTime(0, t, 0.08);
      this.lockGain.gain.setTargetAtTime(0, t, 0.05);
      return;
    }

    const level = 0.08 + Math.min(1.4, throttle) * 0.14 + (throttle > 1.0 ? 0.1 : 0);
    const freq = 210 + mach * 510 + (throttle > 1.0 ? 240 : 0);
    this.jetGain.gain.setTargetAtTime(level, t, 0.07);
    this.jetFilter.frequency.setTargetAtTime(freq, t, 0.07);

    // Subtle cockpit slipstream + high-G buffet air rush
    const buffet = Math.max(0, gForce - 1.4) * 0.032;
    const windLevel = Math.min(0.18, Math.max(0, mach - 0.35) * 0.085 + buffet);
    this.windGain.gain.setTargetAtTime(windLevel, t, 0.08);
    this.windFilter.frequency.setTargetAtTime(680 + mach * 760 + buffet * 2200, t, 0.08);

    // Sidewinder IR growl transitions smoothly to crisp solid lock tone at >= 0.97
    if (lockProgress > 0.12) {
      const solid = lockProgress >= 0.97;
      const baseFreq = solid ? 1210 : 410 + lockProgress * 420;
      const detuneFreq = solid ? 1242 : baseFreq * 1.13 + Math.sin(t * 22) * 18;
      this.lockOsc.frequency.setTargetAtTime(baseFreq, t, 0.04);
      this.lockOsc2.frequency.setTargetAtTime(detuneFreq, t, 0.04);
      const pulse = solid ? 1.0 : 0.35 + 0.65 * (Math.sin(t * (16 + lockProgress * 18)) * 0.5 + 0.5);
      this.lockGain.gain.setTargetAtTime(pulse * 0.055, t, 0.025);
    } else {
      this.lockGain.gain.setTargetAtTime(0, t, 0.04);
    }

    // Tactical cockpit RWR missile alert warning beep-beep
    if (incomingThreat && !this.muted && t - this.lastRwrBeep > 0.42) {
      this.lastRwrBeep = t;
      this.playRwrBeep();
    }
  }

  public playAfterburnerIgnite() {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    if (now - this.lastBurnerThump < 0.8) return;
    this.lastBurnerThump = now;

    // Deep chesty ignition whoomph
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(340, now);
    filter.frequency.exponentialRampToValueAtTime(85, now + 0.45);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.45, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.5);
  }

  public playLockConfirmed() {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    [1180, 1560].forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const g = this.ctx!.createGain();
      g.gain.setValueAtTime(0.09, now + i * 0.055);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.055 + 0.08);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(now + i * 0.055);
      osc.stop(now + i * 0.055 + 0.085);
    });
  }

  private playRwrBeep() {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.setValueAtTime(2150, now);
    osc.frequency.setValueAtTime(1650, now + 0.08);
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1900;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.055, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(filter);
    filter.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  public playSonicBoom() {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    if (now - this.lastMachBang < 2.2) return;
    this.lastMachBang = now;

    // Double N-wave boom thump
    [0, 0.09].forEach((offset, i) => {
      const src = this.ctx!.createBufferSource();
      src.buffer = this.noiseBuffer!;
      const filter = this.ctx!.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(i === 0 ? 580 : 380, now + offset);
      filter.frequency.exponentialRampToValueAtTime(55, now + offset + 0.55);

      const g = this.ctx!.createGain();
      g.gain.setValueAtTime(i === 0 ? 0.68 : 0.42, now + offset);
      g.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.6);

      src.connect(filter);
      filter.connect(g);
      g.connect(this.masterGain!);
      src.start(now + offset);
      src.stop(now + offset + 0.62);
    });
  }

  public playCannonBurst() {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;

    // Low-mid rotary punch
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(165 + (Math.random() - 0.5) * 24, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.055);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.14, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.065);

    // Crisp mechanical breech snap
    const snap = this.ctx.createBufferSource();
    snap.buffer = this.noiseBuffer;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1800;
    const sg = this.ctx.createGain();
    sg.gain.setValueAtTime(0.075, now);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 0.032);
    snap.connect(hp);
    hp.connect(sg);
    sg.connect(this.masterGain);
    snap.start(now);
    snap.stop(now + 0.035);
  }

  public playMissileLaunch() {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;

    // Stage 1: Crisp metallic wing-rail release clunk
    const clunk = this.ctx.createOscillator();
    clunk.type = 'triangle';
    clunk.frequency.setValueAtTime(210, now);
    clunk.frequency.exponentialRampToValueAtTime(68, now + 0.08);
    const cg = this.ctx.createGain();
    cg.gain.setValueAtTime(0.28, now);
    cg.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    clunk.connect(cg);
    cg.connect(this.masterGain);
    clunk.start(now);
    clunk.stop(now + 0.095);

    // Stage 2: Solid-rocket motor ignition roar after brief rail drop (~0.13s)
    const igniteAt = now + 0.13;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1950, igniteAt);
    filter.frequency.exponentialRampToValueAtTime(240, igniteAt + 0.85);
    filter.Q.value = 1.05;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.01, igniteAt);
    g.gain.linearRampToValueAtTime(0.54, igniteAt + 0.045);
    g.gain.exponentialRampToValueAtTime(0.001, igniteAt + 0.88);

    src.connect(filter);
    filter.connect(g);
    g.connect(this.masterGain);
    src.start(igniteAt);
    src.stop(igniteAt + 0.9);
  }

  public playExplosion(scale = 1) {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;

    // Sub-bass shock thump
    const sub = this.ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(110, now);
    sub.frequency.exponentialRampToValueAtTime(26, now + 0.45);
    const subG = this.ctx.createGain();
    subG.gain.setValueAtTime(Math.min(0.75, 0.48 * scale), now);
    subG.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
    sub.connect(subG);
    subG.connect(this.masterGain);
    sub.start(now);
    sub.stop(now + 0.5);

    // Filtered roaring blast tail
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(760 * scale, now);
    filter.frequency.exponentialRampToValueAtTime(42, now + 1.15);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(Math.min(0.88, 0.56 * scale), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 1.2);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.masterGain);
    src.start(now);
    src.stop(now + 1.25);
  }

  public playTargetSwitch() {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(920, now);
    osc.frequency.setValueAtTime(1380, now + 0.032);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.1, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.088);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.095);
  }

  public playFlarePop(pairIdx = 0) {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    // Double staggered pyrotechnic launcher thump + magnesium hiss rip
    const pitchShift = 1 + (pairIdx % 4) * 0.06;
    [0, 0.018].forEach((offset) => {
      const thump = this.ctx!.createOscillator();
      thump.type = 'sine';
      thump.frequency.setValueAtTime((175 + Math.random() * 45) * pitchShift, now + offset);
      thump.frequency.exponentialRampToValueAtTime(52, now + offset + 0.058);
      const tg = this.ctx!.createGain();
      tg.gain.setValueAtTime(0.24, now + offset);
      tg.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.064);
      thump.connect(tg);
      tg.connect(this.masterGain!);
      thump.start(now + offset);
      thump.stop(now + offset + 0.07);

      const src = this.ctx!.createBufferSource();
      src.buffer = this.noiseBuffer!;
      const filter = this.ctx!.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = (2400 + Math.random() * 600) * pitchShift;
      filter.Q.value = 1.2;
      const g = this.ctx!.createGain();
      g.gain.setValueAtTime(0.20, now + offset);
      g.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.14);
      src.connect(filter);
      filter.connect(g);
      g.connect(this.masterGain!);
      src.start(now + offset);
      src.stop(now + offset + 0.15);
    });
  }

  private playSquelchClick(time: number, closing = false) {
    if (!this.ctx || !this.masterGain) return;
    const osc = this.ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.setValueAtTime(closing ? 1320 : 1860, time);
    osc.frequency.exponentialRampToValueAtTime(closing ? 760 : 1240, time + 0.022);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.065, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.028);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(time);
    osc.stop(time + 0.032);
  }

  /**
   * Authentic VHF tactical combat radio transmission:
   * PTT squelch open -> clipped bandpass static bed -> syllable cadence -> squelch close.
   */
  public playRadioCall(kind: 'fox_two' | 'tango_down' | 'flares' | 'warning' | 'chatter') {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;

    const syllables: number[] =
      kind === 'tango_down'
        ? [0.11, 0.09, 0.13, 0.11, 0.12] // "Tan-go down! Splash one!"
        : kind === 'fox_two'
          ? [0.10, 0.14] // "Fox Two!"
          : kind === 'flares'
            ? [0.11, 0.09, 0.12] // "Flares out, break!"
            : kind === 'warning'
              ? [0.09, 0.09, 0.12] // "Mis-sile, check six!"
              : [0.09, 0.11, 0.08, 0.12]; // wingman callout

    let cursor = now + 0.035;
    this.playSquelchClick(now, false);

    // Continuous subtle VHF radio static bed underneath the voice syllables
    const totalDur = syllables.reduce((a, b) => a + b + 0.045, 0.09);
    const staticSrc = this.ctx.createBufferSource();
    staticSrc.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1450;
    bp.Q.value = 1.4;
    const sg = this.ctx.createGain();
    sg.gain.setValueAtTime(0.055, now + 0.02);
    sg.gain.setValueAtTime(0.055, now + totalDur);
    sg.gain.exponentialRampToValueAtTime(0.001, now + totalDur + 0.05);
    staticSrc.connect(bp);
    bp.connect(sg);
    sg.connect(this.masterGain);
    staticSrc.start(now + 0.02);
    staticSrc.stop(now + totalDur + 0.06);

    // Clipped voice formant syllable pulses simulating helmet-mic radio speech
    syllables.forEach((dur, idx) => {
      const fOsc = this.ctx!.createOscillator();
      fOsc.type = 'sawtooth';
      const baseF = kind === 'warning' ? 245 : kind === 'tango_down' ? 198 : 165;
      const pitchMod = baseF + (idx % 2 === 0 ? 28 : -16) + (Math.random() - 0.5) * 20;
      fOsc.frequency.setValueAtTime(pitchMod, cursor);
      fOsc.frequency.linearRampToValueAtTime(pitchMod * (idx === syllables.length - 1 ? 0.88 : 1.09), cursor + dur);

      const vFilter = this.ctx!.createBiquadFilter();
      vFilter.type = 'bandpass';
      vFilter.frequency.setValueAtTime(650 + (idx % 3) * 320, cursor);
      vFilter.frequency.linearRampToValueAtTime(1180 + (idx % 2) * 380, cursor + dur);
      vFilter.Q.value = 3.2;

      const vg = this.ctx!.createGain();
      vg.gain.setValueAtTime(0.001, cursor);
      vg.gain.linearRampToValueAtTime(0.11, cursor + 0.015);
      vg.gain.setValueAtTime(0.095, cursor + dur * 0.72);
      vg.gain.exponentialRampToValueAtTime(0.001, cursor + dur);

      fOsc.connect(vFilter);
      vFilter.connect(vg);
      vg.connect(this.masterGain!);
      fOsc.start(cursor);
      fOsc.stop(cursor + dur + 0.01);

      cursor += dur + 0.045;
    });

    this.playSquelchClick(cursor, true);
  }

  public playTangoDown() {
    this.playRadioCall('tango_down');
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    // Crisp tactical kill confirmation chime underneath the radio call
    [880, 1320].forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      const g = this.ctx!.createGain();
      g.gain.setValueAtTime(0.11, now + i * 0.075);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.075 + 0.22);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(now + i * 0.075);
      osc.stop(now + i * 0.075 + 0.24);
    });
  }

  public playVictoryFanfare() {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      const g = this.ctx!.createGain();
      g.gain.setValueAtTime(0.11, now + i * 0.09);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.09 + 0.55);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(now + i * 0.09);
      osc.stop(now + i * 0.09 + 0.58);
    });
  }

  public dispose() {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.initialized = false;
  }
}
