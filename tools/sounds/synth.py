#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""
Original sound effects for the Hazard Team example (games/hazard-borg), synthesised from scratch: no recordings.

  python3 tools/sounds/synth.py <out dir>        # writes <name>.opus for each sound (ffmpeg), or .wav without ffmpeg

Each sound is a short recipe of oscillators, noise and envelopes below; `SOUNDS` lists them with what the game uses them for.
"""
import math
import os
import random
import shutil
import struct
import subprocess
import sys
import wave

RATE = 44100
TAU = 2 * math.pi


def env(t, attack, release, length):
    """A linear attack and an exponential-ish release over `length` seconds."""
    if t < attack:
        return t / attack
    if t > length - release:
        return max(0.0, (length - t) / release) ** 1.6
    return 1.0


class Noise:
    """White noise through a one-pole low-pass (`cutoff` 0..1) and an optional high-pass."""

    def __init__(self, seed, cutoff=1.0, high=0.0):
        self.r = random.Random(seed)
        self.lp = 0.0
        self.hp_prev = 0.0
        self.hp = 0.0
        self.cutoff = cutoff
        self.high = high

    def __call__(self):
        x = self.r.uniform(-1, 1)
        self.lp += self.cutoff * (x - self.lp)
        if not self.high:
            return self.lp
        self.hp = (1 - self.high) * (self.hp + self.lp - self.hp_prev)
        self.hp_prev = self.lp
        return self.hp


def saw(phase):
    return 2 * (phase % 1.0) - 1


def square(phase, duty=0.5):
    return 1.0 if (phase % 1.0) < duty else -1.0


def render(length, fn):
    return [fn(i / RATE, i) for i in range(int(length * RATE))]


def phaser(length=0.95):
    """A crew phaser: a bright buzzing whine, pitch-wobbled, with a hiss, that swells and holds."""
    n = Noise(1, 0.5, 0.2)
    ph = [0.0, 0.0, 0.0]

    def f(t, i):
        wob = 1 + 0.012 * math.sin(TAU * 31 * t) + 0.02 * math.sin(TAU * 7 * t)
        out = 0.0
        for k, (fr, a) in enumerate(((880, 0.45), (1320, 0.25), (1763, 0.15))):
            ph[k] += fr * wob * (1 + 0.04 * min(1, t * 6)) / RATE
            out += a * saw(ph[k])
        trem = 0.75 + 0.25 * math.sin(TAU * 47 * t)
        return env(t, 0.03, 0.18, length) * (0.55 * out * trem + 0.25 * n())
    return render(length, f)


def borg_weapon(length=0.7):
    """A drone's weapon: a lower, ring-modulated energy blast falling in pitch."""
    n = Noise(2, 0.35)
    ph = [0.0, 0.0]

    def f(t, i):
        fr = 520 * (1 - 0.45 * t / length)
        ph[0] += fr / RATE
        ph[1] += 83 / RATE
        ring = math.sin(TAU * ph[0]) * (0.6 + 0.4 * square(ph[1], 0.3))
        return env(t, 0.01, 0.3, length) * (0.6 * ring + 0.35 * n() * (1 - t / length))
    return render(length, f)


def rifle(length=1.1):
    """A phaser rifle: the phaser's whine an octave lower and fuller, with a thump at its start."""
    n = Noise(5, 0.4, 0.1)
    ph = [0.0, 0.0, 0.0]

    def f(t, i):
        wob = 1 + 0.01 * math.sin(TAU * 23 * t)
        out = 0.0
        for k, (fr, a) in enumerate(((440, 0.5), (660, 0.3), (990, 0.18))):
            ph[k] += fr * wob / RATE
            out += a * saw(ph[k])
        thump = math.sin(TAU * 70 * t) * math.exp(-t * 18)
        return env(t, 0.02, 0.25, length) * (0.5 * out + 0.25 * n()) + 0.6 * thump
    return render(length, f)


def grenade(length=2.2):
    """A grenade: a short whoosh as it is thrown, then, as it lands, a deep boom with a crackling tail."""
    whoosh, boom, crackle = Noise(6, 0.25, 0.05), Noise(7, 0.08), Noise(8, 0.6, 0.3)
    land = 0.78

    def f(t, i):
        out = 0.0
        if t < land:
            out += 0.25 * whoosh() * math.sin(math.pi * t / land)
        else:
            u = t - land
            out += math.exp(-u * 4) * (0.9 * boom() + 0.6 * math.sin(TAU * (48 - 20 * min(1, u)) * u))
            out += 0.35 * crackle() * math.exp(-u * 2.5) * (1 if crackle.r.random() < 0.3 else 0.2)
        return out * env(t, 0.01, 0.4, length)
    return render(length, f)


def baton(length=0.45):
    """A stun baton's blow: a sharp electric crack, a buzz and a dull thud."""
    n = Noise(9, 0.9, 0.4)
    ph = [0.0]

    def f(t, i):
        ph[0] += 120 / RATE
        buzz = square(ph[0], 0.2) * math.exp(-t * 9)
        crack = n() * math.exp(-t * 30)
        thud = math.sin(TAU * 90 * t) * math.exp(-t * 14)
        return env(t, 0.002, 0.15, length) * (0.7 * crack + 0.35 * buzz + 0.5 * thud)
    return render(length, f)


def combadge(length=0.32):
    """The combadge's chirp: two quick bright blips."""
    def f(t, i):
        fr = 1480 if t < 0.12 else 2210
        local = t if t < 0.12 else t - 0.14
        if 0.12 <= t < 0.14:
            return 0.0
        e = math.exp(-local * 22)
        return 0.5 * e * (math.sin(TAU * fr * t) + 0.3 * math.sin(TAU * fr * 2 * t) + 0.12 * math.sin(TAU * fr * 3 * t))
    return render(length, f)


def tricorder(length=0.9):
    """A tricorder's scan: a run of short square-wave blips at scattered pitches."""
    r = random.Random(3)
    notes = [r.choice((1760, 2093, 2349, 2637, 3136)) for _ in range(12)]

    def f(t, i):
        k = int(t / 0.075)
        local = t - k * 0.075
        if k >= len(notes) or local > 0.05:
            return 0.0
        return 0.18 * math.exp(-local * 40) * square(notes[k] * t)
    return render(length, f)


def transporter(length=2.6, rising=True):
    """The transporter: a shimmering cluster of high tones and sparkle, swelling and fading (rising for a beam-in)."""
    n = Noise(4, 0.9, 0.6)
    r = random.Random(5)
    partials = [(r.uniform(1200, 3400), r.uniform(0, TAU), r.uniform(3, 9)) for _ in range(14)]

    def f(t, i):
        u = t / length
        sweep = 1 + (0.3 * u if rising else 0.3 * (1 - u))
        out = sum(math.sin(TAU * fr * sweep * t + p) * (0.5 + 0.5 * math.sin(TAU * am * t + p)) for fr, p, am in partials) / len(partials)
        sparkle = n() * (0.5 + 0.5 * math.sin(TAU * 13 * t))
        shape = math.sin(math.pi * u) ** 0.8
        return shape * (0.55 * out + 0.3 * sparkle)
    return render(length, f)


def borg_ambience(length=8.0):
    """The cube: a low drone with slow beating, a mechanical pulse every two seconds and a faint hiss. Loops seamlessly."""
    n = Noise(6, 0.02)
    h = Noise(7, 0.6, 0.5)

    def f(t, i):
        drone = 0.32 * math.sin(TAU * 55 * t) + 0.22 * math.sin(TAU * 55.5 * t) + 0.16 * math.sin(TAU * 82.5 * t) + 0.08 * math.sin(TAU * 110.25 * t)
        beat = t % 2.0
        pulse = math.exp(-beat * 9) * math.sin(TAU * 48 * beat) * 0.5 + math.exp(-max(0, beat - 0.25) * 12) * (beat > 0.25) * math.sin(TAU * 41 * beat) * 0.3
        rumble = n() * 1.8
        return 0.6 * drone * (0.85 + 0.15 * math.sin(TAU * t / length)) + pulse + 0.3 * rumble + 0.025 * h()
    return render(length, f)


def drone_awaken(length=1.6):
    """A drone stirring: a hydraulic hiss, then a rising servo whine and a clunk."""
    n = Noise(8, 0.7, 0.3)
    ph = [0.0]

    def f(t, i):
        hiss = n() * math.exp(-t * 3) * 0.5
        whine = 0.0
        if t > 0.3:
            ph[0] += (300 + 700 * min(1, (t - 0.3) / 0.9)) / RATE
            whine = 0.25 * square(ph[0], 0.35) * env(t - 0.3, 0.05, 0.25, length - 0.3)
        clunk = math.exp(-max(0, t - 1.25) * 30) * (t > 1.25) * math.sin(TAU * 70 * t) * 0.8
        return hiss + whine + clunk
    return render(length, f)


def drone_fall(length=1.1):
    """A drone going down: a metallic clang and a heavy thud."""
    n = Noise(9, 0.3)

    def f(t, i):
        clang = sum(math.sin(TAU * fr * t) * math.exp(-t * d) for fr, d in ((410, 7), (1033, 9), (1677, 12), (2290, 15))) * 0.25
        thud = math.exp(-max(0, t - 0.35) * 14) * (t > 0.35) * (math.sin(TAU * 52 * t) + 0.6 * n()) * 0.9
        return clang + thud
    return render(length, f)


def borg_shield(length=0.75):
    """A drone's adaptive shield taking a hit: a chorused shimmer sweeping up."""
    n = Noise(10, 0.8, 0.4)

    def f(t, i):
        u = t / length
        out = sum(math.sin(TAU * (600 + 900 * u) * k * t + k) / k for k in (1, 1.5, 2.01, 3.02))
        return env(t, 0.02, 0.35, length) * (0.3 * out * (0.6 + 0.4 * math.sin(TAU * 23 * t)) + 0.2 * n())
    return render(length, f)


def node_overload(length=3.6):
    """The relay node failing: a rising whine, crackling, then a deep boom that dies away."""
    n = Noise(11, 0.9, 0.2)
    b = Noise(12, 0.05)
    r = random.Random(13)
    crackles = sorted(r.uniform(0.3, 2.0) for _ in range(28))
    ph = [0.0]

    def f(t, i):
        out = 0.0
        if t < 2.1:
            ph[0] += (200 + 1800 * (t / 2.1) ** 2) / RATE
            out += 0.3 * saw(ph[0]) * (t / 2.1)
            for c in crackles:
                if 0 <= t - c < 0.03:
                    out += n() * 0.9
        else:
            u = t - 2.1
            out += math.exp(-u * 2.2) * (0.9 * math.sin(TAU * 38 * u * (1 - 0.2 * u)) + 1.6 * b())
        return out
    return render(length, f)


def borg_combat(length=12.0):
    """Combat music: a driving low ostinato over a held minor drone and a pulse, two bars that loop (120 bpm)."""
    beat = 0.5
    bass = [41.2, 41.2, 49.0, 41.2, 43.65, 41.2, 55.0, 49.0]  # E1 E1 G1 E1 F1 E1 A1 G1
    ph = [0.0, 0.0]
    n = Noise(14, 0.9, 0.7)

    def f(t, i):
        step = int(t / (beat / 2)) % len(bass)
        local = t % (beat / 2)
        ph[0] += bass[step] * 2 / RATE
        b = (saw(ph[0]) * 0.5 + square(ph[0] * 0.5) * 0.25) * math.exp(-local * 6)
        pad = sum(math.sin(TAU * fr * t) for fr in (164.8, 196.0, 246.9)) / 3 * (0.7 + 0.3 * math.sin(TAU * t / length))
        kick_t = t % beat
        kick = math.sin(TAU * (60 + 90 * math.exp(-kick_t * 30)) * kick_t) * math.exp(-kick_t * 12)
        hat_t = (t + beat / 2) % beat
        hat = n() * math.exp(-hat_t * 60) * 0.5
        return 0.45 * b + 0.18 * pad + 0.6 * kick + 0.15 * hat
    return render(length, f)


SOUNDS = {
    "phaser": phaser,            # presentation sounds.phaserCrew: the away team's shots
    "borg_weapon": borg_weapon,  # sounds.phaserOther: the drones' shots
    "rifle": rifle,              # sounds.rifle: the phaser rifle's shots
    "grenade": grenade,          # sounds.grenade: a grenade thrown and bursting
    "baton": baton,              # sounds.strike: a blow with the stun baton
    "combadge": combadge,        # sounds.combadge
    "tricorder": tricorder,      # sounds.tricorderChirp
    "beam_in": lambda: transporter(2.6, True),   # sounds.beamIn
    "beam_out": lambda: transporter(2.6, False),  # sounds.beamOut
    "borg_hum": borg_ambience,   # ambience of the chamber
    "drone_awaken": drone_awaken,
    "drone_fall": drone_fall,
    "borg_shield": borg_shield,
    "node_overload": node_overload,
    "borg_combat": borg_combat,  # music while the drones fight
}


def write(path, samples):
    peak = max(1e-6, max(abs(s) for s in samples))
    gain = 0.89 / peak
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(b"".join(struct.pack("<h", int(max(-1, min(1, s * gain)) * 32767)) for s in samples))


def main(out):
    os.makedirs(out, exist_ok=True)
    ffmpeg = shutil.which("ffmpeg")
    for name, recipe in SOUNDS.items():
        wav = os.path.join(out, f"{name}.wav")
        write(wav, recipe())
        if ffmpeg:
            subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-i", wav, "-c:a", "libopus", "-b:a", "64k", os.path.join(out, f"{name}.opus")], check=True)
            os.remove(wav)
        print(f"synth: {name}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: synth.py <out dir>")
    main(sys.argv[1])
