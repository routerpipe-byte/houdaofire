# 把 mp3 解成单声道 16 位 wav（采样率不变）。这台机器没有 ffmpeg，两条路都能走：
#   python tools/art/mp3towav.py 输入.mp3 输出.wav      （用 miniaudio，快，genvoice.mjs 走这条）
#   blender.exe -b -P tools/art/mp3towav.py -- 输入.mp3 输出.wav                              （用 Blender 自带的 aud，没装 miniaudio 时的退路）
import sys, wave, array

args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
if len(args) != 2:
    sys.exit('用法: mp3towav.py 输入.mp3 输出.wav')
src, out = args

try:
    import miniaudio
    sound = miniaudio.mp3_read_file_s16(src)
    rate, channels, samples, via = sound.sample_rate, sound.nchannels, sound.samples, 'miniaudio'
    mono = samples if channels == 1 else array.array('h', (sum(samples[i:i + channels]) // channels for i in range(0, len(samples), channels)))
except ImportError:
    import aud, numpy
    sound = aud.Sound.file(src)
    rate, channels, via = int(sound.specs[0]), sound.specs[1], 'aud'
    mono = array.array('h', (numpy.clip(sound.data().mean(axis=1), -1, 1) * 32767).round().astype('<i2').tobytes())

with wave.open(out, 'wb') as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate); w.writeframes(mono.tobytes())
print('mp3towav', via, src, '->', out, f'{rate}Hz', f'{channels}ch', f'{len(mono) / rate:.3f}s')
