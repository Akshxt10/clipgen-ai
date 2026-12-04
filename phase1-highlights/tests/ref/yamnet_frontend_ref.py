"""
Independent reference for YAMNet's log-mel front-end, written in numpy from the PUBLISHED parameters
(tensorflow/models research/audioset/yamnet: params.py + features.py + tf.signal.linear_to_mel_weight_matrix semantics).
It is used ONLY to generate tests/fixtures/yamnet-frontend-ref.json, which tests/yamnet-frontend.test.mjs compares the JavaScript
implementation against. It was written by the same author as the JavaScript, from the same published description, and was NOT checked
against TensorFlow (not installed here) or against the real ONNX model. Run:  python3 tests/ref/yamnet_frontend_ref.py > tests/fixtures/yamnet-frontend-ref.json
"""
import json, numpy as np
SR = 16000; WIN = 400; HOP = 160; NFFT = 512; BANDS = 64; LO = 125.0; HI = 7500.0; OFFSET = 0.001; PATCH = 96; PHOP = 48

def hz_to_mel(f): return 1127.0 * np.log(1.0 + f / 700.0)

def mel_matrix():
    bins = NFFT // 2 + 1
    lin = np.linspace(0.0, SR / 2.0, bins)[1:]                      # DC bin is zeroed (bands_to_zero = 1)
    mel = hz_to_mel(lin)[:, None]
    edges = np.linspace(hz_to_mel(LO), hz_to_mel(HI), BANDS + 2)
    lower, center, upper = edges[:-2][None, :], edges[1:-1][None, :], edges[2:][None, :]
    lw = (mel - lower) / (center - lower); up = (upper - mel) / (upper - center)
    w = np.maximum(0.0, np.minimum(lw, up))
    return np.vstack([np.zeros((1, BANDS)), w])                     # [257, 64]

def test_signal(sec=3.0):
    n = int(sec * SR); t = np.arange(n) / SR
    x = 0.30 * np.sin(2 * np.pi * 220 * t) + 0.20 * np.sin(2 * np.pi * 1330 * t) + 0.15 * np.sin(2 * np.pi * (300 + 900 * t / sec) * t)
    x += 0.05 * np.sin(2 * np.pi * 3100 * t) * (np.sin(2 * np.pi * 3 * t) > 0)
    return x.astype(np.float32)

def log_mel(x):
    x = x.astype(np.float64)
    n = 1 + (len(x) - WIN) // HOP
    win = 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(WIN) / WIN)       # periodic Hann
    frames = np.stack([x[i * HOP:i * HOP + WIN] * win for i in range(n)])
    mag = np.abs(np.fft.rfft(frames, n=NFFT, axis=1))
    return np.log(mag @ mel_matrix() + OFFSET)

if __name__ == '__main__':
    x = test_signal(); lm = log_mel(x)
    npatch = 1 + (lm.shape[0] - PATCH) // PHOP
    patches = np.stack([lm[i * PHOP:i * PHOP + PATCH] for i in range(npatch)])
    mm = mel_matrix()
    print(json.dumps({
        'frames': int(lm.shape[0]), 'patches': int(npatch),
        'melMatrixRowSums': [round(float(v), 9) for v in mm.sum(axis=0)[:8]], 'melMatrixNonzero': int((mm > 0).sum()),
        'logMelSample': [[int(i), int(j), round(float(lm[i, j]), 6)] for i in (0, 37, 150, 290) for j in (0, 5, 20, 40, 63)],
        'patchSample': [[int(p), int(i), int(j), round(float(patches[p, i, j]), 6)] for p in (0, npatch - 1) for i in (0, 50, 95) for j in (3, 33, 60)],
        'logMelMean': round(float(lm.mean()), 6), 'logMelStd': round(float(lm.std()), 6)
    }, indent=1))
