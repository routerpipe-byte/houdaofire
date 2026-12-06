# 素材来源

仓库里的人物、第一人称手臂、武器、手雷、炸弹、人质、地图「回廊」、界面、脚步 / 命中 / 界面声 / 背景音乐，都是本项目制作的。
模型的做法是：自己出设定图 → 图片生成 3D（Tripo）→ Blender 脚本清理、绑骨、摆位，脚本在 `tools/`。配音（`public/assets/audio/own/`）是用 ElevenLabs 的语音合成念的，本机加了对讲机音色。

用到的别人的素材：

| 素材 | 位置 | 来源 | 许可 |
| --- | --- | --- | --- |
| 枪声、爆炸声 | `public/assets/audio/*-shot*.wav`、`*explosion*` | Michel Baradari (apollo-music.de)，OpenGameArt | CC BY 3.0，本项目做过加工（狙击枪、手雷、炸弹的声音由 `tools/audio/build-heavy.ts` 从步枪、霰弹枪、爆炸声加工而成） |
| 换弹、机械声 | `public/assets/audio/reload-*`、`weapon-mech` 等 | SpringySpringo，OpenGameArt | CC0 |
| 贴图、光照图 | `public/assets/environment/` | Poly Haven (polyhaven.com) | CC0 |

枪械的数值和后坐力规则参考了 [ReGameDLL_CS](https://github.com/s1lentq/ReGameDLL_CS)（MIT 许可），只取了数值和算法，代码是自己写的。

本仓库不含任何 Valve 的模型、贴图、地图、录音。
