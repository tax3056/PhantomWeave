# 自定义模板写法指南

> 本文件保存 nuclei-skill 关于编写自定义 Nuclei 模板的方法论。SKILL.md 路由器定位到本文件后 `read` 取细节。

## Working with custom templates

If the user asks for help writing a Nuclei template:

- First identify whether they need HTTP, DNS, TCP, SSL, file, headless, JavaScript, or workflow logic.
- Produce a small starter template, not a giant generic scaffold.
- Prefer a single matcher/extractor path that clearly proves the detection logic.
- Tell them to validate with `nuclei -validate -t <template>` before scanning.
- If they only need to run an existing template, do not drift into full DSL teaching.

If the request turns into deep template authoring, syntax reference, or workflow design, keep the answer practical and centered on the smallest working example.

## 模板写法要点

1. **协议面先定位** — HTTP / DNS / TCP / SSL / file / headless / JavaScript / workflow,不同协议面的关键字段不一样,先确定再写。
2. **小起步** — 一个 matcher + 一个 extractor 跑通,胜过一上来铺一大套通用脚手架。
3. **强制 validate** — `nuclei -validate -t <template>` 先过语法,再做整批扫。
4. **不为"只跑一个现成模板"的用户讲 DSL** — 用户只是想跑一个已有模板时,不要把话题漂移到模板语法/DSL 教学。
5. **深度模板/工作流** — 真要写复杂模板、workflow、深度 DSL 时,以最小可工作示例为中心,不要堆理论。

## 校验与运行

```bash
# 1. 先 validate 语法
nuclei -validate -t /path/to/template.yaml

# 2. 跑单目标验证逻辑
nuclei -u https://target.example -t /path/to/template.yaml

# 3. (可选) 草稿调试,出现语法问题且用户明确想测草稿时,才用 -nss
nuclei -u https://target.example -t /path/to/template.yaml -nss
```

`-nss` 仅作调试辅助,不要作为默认推荐。
