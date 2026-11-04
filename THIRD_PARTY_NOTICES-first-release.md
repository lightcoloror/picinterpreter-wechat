# 图语家0.1源码交付：第三方素材说明

本说明复用2026-11-04来源核验，适用于本轮未改变的17张CBoard类别图及既有素材；原v11补充作为历史保留。下文引用路径为历史定位，当前证据随包位于compliance/evidence。

# 图语家0.1 v11：第三方素材交付补充

2026-11-04（Asia/Shanghai）｜Codex（精确运行模型未独立核验）。这是本地交付补充，不改写既有归档或源码/产物指纹，不代表已经公开分发。

## 范围与原包

v11源码归档及构建继续沿用`../tuyujia-minimum-support-alignment-20261104/source-delivery-v11/`和对应构建记录。代码GPL、图符许可及微信插件分别处理；本补充不授权其他图符，也不修改当前产品中的许可字段。

## 17张CBoard类别图的新来源证据

此前“逐图独立许可未找到”的记录保留；本轮补到的是更直接的**仓库级Symbols许可声明**，不是把代码GPL套给图片：

- CBoard首次提交：`22dc5623601b43c539be11d368fe0353c10b3933`。
- 该提交[README的License段](https://github.com/cboard-org/cboard/blob/22dc5623601b43c539be11d368fe0353c10b3933/README.md#license)明确区分Code GPLv3及Symbols CC BY-SA 2.0 UK。
- 本地Git原始README按字节保留在`upstream-introduction-README.md`，SHA-256为`98af1ea6d3b78942761b6351992144f29bcdc64898dd37f1ec482f065813bf2e`。网页本轮未直接读到该历史URL，Git blob是本轮直接证据。
- 17张源SVG与首次提交中同名`public/images/*.svg`逐项比较，XML树在仅忽略根节点width/height后17/17一致；不称逐字节一致。根尺寸是本项目显式补足的修改，导出PNG还包含缩放/背景等既有生成处理。
- 逐文件路径、哈希、上游历史和来源URL见`cboard-symbol-lineage.json`；比较器6项正/负对照见`test_symbol_lineage.py`。

建议采用的署名说明：

> CBoard类别图：来源为CBoard及其原始图符贡献者，依据首次提交的Symbols许可声明记录为CC BY-SA 2.0 UK；图语家为小程序补足根节点尺寸，并转换/缩放为包内PNG。保留原始来源、许可链接和修改说明，不暗示上游为图语家背书。

适用条件：[CC BY-SA 2.0 UK](https://creativecommons.org/licenses/by-sa/2.0/uk/)允许商业用途，同时要求适当署名和适用的相同方式共享。此处列出的来源与许可依据是事实记录；对仓库声明覆盖这些文件的认定是有来源的工程许可判断，并非独立法院裁决或逐图作者保证。不要把未列入的`cboardRoot.png`、`picseepal.png`、品牌标记或其他图库自动套成此许可。

## ARASAAC与收费判断

继续保留Sergio Palao、Government of Aragón、ARASAAC、CC BY-NC-SA及原素材身份。依据本聊天用户修正，不因收费订阅直接推定违规，也不把先发询证设为唯一前置。SymboTalk的官方云服务成本收费实践、Cboard分层及CoughDrop的经许可声明见[当前判断](../tuyujia-minimum-support-alignment-20261104/同类产品收费与许可判断修正.md)。

图语家未取得本轮新增的个别授权。拟收费AI API部分的具体边界尚未从上述例子直接证实；0.1 noAI候选仍关闭AI/textAI，不新增费用、支付或调用。素材署名、派生作品及使用限制不因本补充消失。

## 已保留的其他条件

Mulberry仍按当前上游CC BY-SA 4.0及其署名、图符本身免费可获得、派生共享要求；不将不同图库统一标为可商用。WechatSI仍是平台加载的独立插件，不包含在本候选源码中，不把示例项目MIT当成插件服务许可或数据留存承诺。

## 意图／决策／理由／证据／生效范围

- 意图：补齐可以从现有仓库取得的许可证据，停止仅以“缺逐图授权书”或“收费”放大阻塞。
- 决策：新增交付补充与当前事项清单，旧档案、旧失败及原候选不动；不擅自改release-readiness布尔值。
- 理由：首次提交的显式Symbols声明与逐文件可追溯性比单看当前代码GPL更有解释力，仍须保留其证据级别。
- 证据：本目录Git来源审计、比较器对照及上一轮收费判断修正；不计为新手机或临床验收。
- 生效范围：本地最低上线准备与交付说明；未推送、部署、提审、发布或写入Obsidian正式库。
