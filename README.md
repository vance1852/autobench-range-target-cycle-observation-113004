# 车载测距联调的扫描相位与反射板复测

fixtures/program.txt 保存源声明或示例规程。fixtures/records.json 保存与之对应的合成工位或业务记录。

## 交换约定

phase 为受控发射轮偏移。rx 为实际接收窗。fit 标识布置。ready 不代表相位更新，observed-phase 是实见。sameReturn 表示两个假设均符合距离。

## 读取资料

fixtures/wire.json 含两次 TCP 连接的分片，十六进制内容拼接后为 UTF-8 的换行分隔 JSON。测试只用回环地址重新传送字节。channel 标明记录种类，session 是来源局部键，record 为原记录。分片边界没有消息含义。

使用 Node.js 24.22.2 和标准库。运行 node --test 核对输入及回环通信，运行 node input.mjs 查看输入摘要。读取入口也接受同结构资料目录。manifest.json 保存规程和记录原件的 SHA-256。

## 联调引擎

在读取入口之上，本地联调由四个纯标准库模块组成，全部以合成资料驱动、不接真实车辆：

- wire.mjs：把两次 TCP 连接的十六进制分片做跨字节成帧（分片边界无消息含义），按连接（重连批次）与 session 保留每条信封来源。
- timeline.mjs：重建布置区间与设备实见相位。ready 只是相位请求，observed-phase 才改变实见相位；board moved 切换全局布置；带 received 的扫描片按自带 fit 归属原布置，并挂接它来自哪次连接。
- analyze.mjs：逐扫描片裁决假设、判定独立扇区覆盖、展开接收窗、在预算内选复测报价，并列出下一轮应保检验。
- cli.mjs：node cli.mjs [资料目录] 输出中文摘要，加 --json 输出完整机器可读报告。

### 裁决规则

1. possible 中 sameReturn 与回波距离相等的每个来源都是候选；local 与 other 同时存活即为“同距可混”，不能任选其一证明覆盖。
2. other 串扰只能由三类证据排除：facet（显式分面属本布置而对方扇区不可见）、solo-slot（对方暂停的独立时段，扫描片自带 soloSlot 执行证据）、phase-confirmed（对方在扫描开始前已有 observed-phase 且实见相位与本车不同；ready 不算实见）。
3. 显式分面不在本布置 targets 清单内的观察判 forbidden，不可混入本布置覆盖。
4. 覆盖按“布置 + 独立扇区”判定：该布置下任一相关观察仍有其他解释，扇区即为 open；合格结论保存后不被后续标靶移动抹除，可经新批次 records.retainedConclusions 带入下一轮。
5. 晚到证据只归属记录自带布置；事后才出现的相位证据不回溯改写旧观察，旧疑问必须靠特定角度或独立时段复测关闭。

### 复测计划

selectPlan 在 budget 内做 0/1 选择：优先关闭最多开放疑问（按布置/扇区/同距值归组），平手取动作数多、再取费用低。未入选报价与未关闭疑问进入 retainNextRound。previewPhaseChange 给出调相前后的接收窗，并同时列出受影响车辆与仍保留的合格窗口。
