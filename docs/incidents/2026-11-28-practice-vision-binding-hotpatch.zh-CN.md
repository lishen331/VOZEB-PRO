# 无限练习图片理解绑定热修复（2026-11-28）

- 现象：逻辑模型路由绑定已声明支持图片输入，练习图片理解列表和路由仍只看渠道模型配置。
- 修复：列表和实际路由复用同一个绑定能力判定；坚持同渠道、同上游文本模型、启用绑定及练习渠道资格。保留既有生产隔离、能力池开关与回退策略。
- 生产基线：`64d4a37be62cb6f35588d6ae9f154d0593e9b2f8` / BUILD_ID `UznpiCi_4noiP91pBJF4-`。容器内仅替换两个服务器端 chunk；只重启 app，未重启 Worker，未修改数据库、渠道配置、测试环境或 GitHub。
- 验证：50 项相关测试及 TypeScript 通过；同一生产 chunk 对照夹具复现后，通过候选列表、路由、生产专用/停用渠道、显式不支持视觉、身份权限的回归。已核对线上文件哈希、JS 语法和 edu/gammatv 就绪状态，未发起真实付费请求，登录后的业务验证由用户进行。
- 回滚：`/opt/vozeb-pro/production/hotpatches/practice-vision-binding-20261128/hotpatch.sh rollback`，先核对镜像、BUILD_ID 和补丁后哈希；在该目录 `original/` 留存原件。容器重建会清除容器内临时补丁，正式发布应先同步本次源码。

以下为补丁前哈希、补丁后哈希、文件名：

```text
27c18039df5e3fb2cb44ad21ad4a6dc6abff5d4a87f207451cb915003e9308cf 6fe4048ec4f0f29162e29b1d1ccc55e8d06ac0ff971bfaa2aa321f7569961f71 src_lib_server_1w2n9mc4uhimm._.js
d411ef5b64d875e96cf9c3506ea9c02293960dd0a1bb8f5ac8ee6450b69762d8 b83b0d88ec12e371b20bb6f4f5b8aca4ef8588a6321d7630c583943a55172e90 _100z2kjxd1zmf._.js
```
