# 页面脚本

**简体中文** · [English](scripts.md)

## 页面脚本怎么运行

Hachime 通过控制台的**脚本库**扩展自己托管的页面。当前没有独立的 Page 插件安装器、包仓库或运行沙箱。你可以编写可信的 JavaScript，选择投放项目和注入位置。

1. 管理员保存共享定义。新脚本默认关闭。保存后的定义会影响所有启用它的项目，编辑器里未保存的草稿不会下发。
2. 访客请求托管的 HTML 时，网关选定站点版本，读取项目覆盖设置并替换变量，将脚本插入本次返回的 HTML。上传的文件保持原样。
3. 脚本在访客浏览器里以站点权限运行。已经打开的页面继续使用原来的代码。单页应用内部切换路由不会触发重新注入。

脚本作用于整个项目，包括线上版、灰度候选版和固定版本预览。它不会在第三方页面执行，也不会改写绕过网关直接从对象存储读取的页面或独立的 JS、CSS 文件。修改共享脚本前，请先在单独的测试项目上验证。

启用 vConsole 这类共享脚本前，请确认线上访客也需要它。只排查一次预览时，用[手机调试](previews.zh-CN.md#手机调试)。

## 设置生效范围

打开**脚本**，选择脚本后进入**生效范围**。每个项目和独立环境最初都跟随脚本的共享默认规则。例如，独立环境 `demo-qa` 有自己的开关和参数，不会沿用 `demo` 的参数值。

选择**固定为关闭**或**固定为启用**，无需先切换就能保留当前状态。切换开关、指定注入位置或保存参数时，也会为该行单独保存开关状态。即使把开关切回与默认值相同，清空参数或让位置跟随默认，这个开关也会保留。选择**恢复继承**并确认，才会一并删除该行的开关、位置和参数设置。

范围列表显示参数填写情况。点击该行的**参数**，控制台才向网关请求该项目中这一个脚本的值。旧网关缺少专用接口时，控制台会停止读取并提示更新，不会回退到包含其他项目参数的旧列表。请配套更新网关和控制台后重试。访客可以查看插入页面的内容，请勿填入密钥。

## 在测试项目启用脚本

用管理员密钥登录控制台，打开**脚本**，新建 `site-marker`，保持默认关闭，注入位置选 `head-end`。在参数设置中声明变量 `site_name`。粘贴下面的完整代码，包含两端的标签，然后保存定义。

```html
<script>
  document.documentElement.dataset.site = "{{site_name}}";
</script>
```

在这个脚本的投放列表中选中测试项目 `demo-site`，将 `site_name` 填为 `demo-site`，再为该项目启用脚本。刷新经 Hachime 提供的版本预览，在浏览器开发者工具里检查 `<html>` 元素，应该能看到 `data-site="demo-site"`。

**只填写可信的固定值。** 变量名由字母、数字和下划线组成，不能以数字开头。网关会按文本替换 `{{variable}}`，缺失值变为空字符串，不会自动转义 JavaScript 或 HTML。上例的值请只用字母、数字和短横线，切勿填入密钥或访客输入。

## 选择注入位置

| 位置 | 适用场景 |
| --- | --- |
| `head-start` | 提前初始化，不依赖页面元素或版本元数据 |
| `head-end` | 默认位置，适合上面的简单标记 |
| `body-start` | 在页面原有的正文之前插入组件 |
| `body-end` | 读取已有页面元素和版本元数据，挂载更新提示或帮助模块 |

网关插入脚本后，才把运行时元数据追加到头部。在头部同步执行的代码可能还读不到这些标签。需要元数据时选 `body-end` 或等到 `DOMContentLoaded`。如果想跟随站点代码维护脚本，也可以使用完整的 `<script defer src="/assets/help.v1.js"></script>`，先确认每个生效版本都能提供该文件。

## 使用仓库里的更新提醒

仓库提供了可选的 [version-update.html](../apps/server/scripts/library/version-update.html) 示例。它不会自动安装。把完整文件粘贴到新脚本中，注入位置选 `body-end`，在测试项目启用。请保留文件内的图片数据。升级 Hachime 后，已保存的副本仍需要自行检查和更新。

当前仓库示例会等到 `DOMContentLoaded` 再读取 `meta[name="mofu:version"]` 和 `meta[name="mofu:rolloutVariant"]`，可放在头部。`stable` 是稳定版，`candidate` 是灰度候选，`preview` 是固定预览。后两种页面跳过检查。页面加载完成、标签页重新可见以及每隔 10 分钟，都会尝试向当前页面发起同源 `HEAD` 检查。请求移除地址片段，设置 `_t` 查询参数，使用 `cache: "no-store"`。页面隐藏或上次请求没结束时跳过检查。响应成功且 `X-Release-Version` 与当前版本不同时，页面可以弹出提示。超时或网络失败不影响继续使用。

点击**刷新**才会重新加载。关闭后，本页不再提醒。示例不会保存表单草稿，手动刷新仍可能丢失编辑内容。编辑器类站点应先接入自己的保存逻辑。

## 自己设计更新提醒

下面是一份可独立使用的精简示例。和仓库里的版本二选一，注入位置选 `body-end`，把 `demo-site` 换成你的项目标识。它只在顶层线上页面检查，并拒绝重定向。缺少 `mofu:rolloutVariant` 的旧网关上，它会安全退出。项目主域名的 `HEAD` 读取稳定版，所以灰度候选页面应跳过比较。固定预览地址始终指向指定版本。

```html
<script>
(() => {
  const meta = key => document.querySelector('meta[name="mofu:' + key + '"]')?.content;
  const version = meta("version");
  if (window.top !== window || meta("project") !== "demo-site") return;
  if (!version || meta("rolloutVariant") !== "stable" || window.demoUpdates) return;
  window.demoUpdates = true;

  function show() {
    const bar = document.createElement("aside");
    const message = document.createElement("span");
    message.setAttribute("role", "status");
    message.textContent = "线上版本已变化，请先保存草稿。 ";
    const refresh = document.createElement("button");
    const later = document.createElement("button");
    refresh.type = later.type = "button";
    refresh.textContent = "刷新";
    later.textContent = "稍后";
    later.onclick = () => bar.remove();
    refresh.onclick = () => {
      if (window.confirm("刷新会丢失未保存的内容。确认已保存并刷新？")) location.reload();
    };
    bar.append(message, refresh, later);
    document.body.prepend(bar);
  }

  let busy = false;
  let done = false;
  async function check() {
    if (done || busy || document.visibilityState !== "visible") return;
    busy = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const url = new URL(location.href);
      url.hash = "";
      url.searchParams.set("_t", String(Date.now()));
      const response = await fetch(url, {
        method: "HEAD", mode: "same-origin", redirect: "error",
        cache: "no-store", signal: controller.signal
      });
      const remote = response.headers.get("X-Release-Version");
      if (!response.ok || !remote || remote === version) return;
      if (document.visibilityState !== "visible") return;
      done = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      show();
    } catch {
      // 网络中断时等下次检查。
    } finally {
      clearTimeout(timeout);
      busy = false;
    }
  }
  const timer = setInterval(check, 600000);
  document.addEventListener("visibilitychange", check);
  if (document.readyState === "complete") check();
  else window.addEventListener("load", check, { once: true });
})();
</script>
```

验证时保留一个线上 v1 标签页。发布并激活 v2，再切回旧标签页，检查网络面板里的同源 `HEAD` 响应和刷新提示。取消确认可以继续编辑，点**稍后**会停止当前文档的后续提醒。仅上传候选 v2 时，线上 v1 页面应保持安静。

## 做一个帮助模块

这个示例不依赖外部库，也不会发送网络请求。它会在自己的页面底部添加一块可用键盘展开的帮助内容。选择 `body-end`，替换项目标识和文案。把组件放在应用挂载点外面，避免应用重新渲染时将它移除。

```html
<script>
(() => {
  const project = document.querySelector('meta[name="mofu:project"]')?.content;
  if (window.top !== window || project !== "demo-site") return;
  if (document.getElementById("demo-help")) return;
  const box = document.createElement("details");
  box.id = "demo-help";
  const title = document.createElement("summary");
  title.textContent = "如何在页面内查找？";
  const text = document.createElement("p");
  text.textContent = "电脑上按 Ctrl + F，Mac 上按 Command + F，输入关键词。";
  box.append(title, text);
  document.body.append(box);
})();
</script>
```

## 排查与停用

- **标记或帮助模块没有出现。** 核对投放项目与已保存的脚本定义，检查经网关返回的 HTML。查看浏览器控制台是否拦截了脚本，排查 CDN 或 Service Worker 缓存的旧 HTML。
- **内容安全策略 CSP。** 遵守 `script-src` 与 `connect-src`。不允许内联脚本时，改为发布经审查且符合站点策略的同源 JS 文件。仓库示例还使用了内联样式和数据图片，请保持现有安全限制。
- **没有更新提醒。** 核对 `mofu:project`、`mofu:version`、`mofu:isCurrent` 和响应版本头，确认代理转发了 `HEAD` 及响应头。版本变化也可能是回滚。
- **需要撤回。** 在项目中停用脚本并刷新。恢复继承会移除项目覆盖，默认开启的脚本可能重新启用。切换站点版本不会撤销脚本编辑。已经打开的标签页需要刷新才能停止旧代码的定时器和监听器。
