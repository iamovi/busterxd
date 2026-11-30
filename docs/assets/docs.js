/* busterxd docs — navigation, search, theme, code blocks. No dependencies. */

const NAV = [
  { title: "Overview", items: [{ label: "Introduction", href: "index.html" }] },
  {
    title: "Get started",
    items: [
      { label: "Getting started", href: "getting-started.html" },
      { label: "Install", href: "install.html" },
    ],
  },
  {
    title: "Providers",
    items: [
      { label: "Cloudflare Pages", href: "cloudflare-pages.html" },
      { label: "GitHub Pages", href: "github-pages.html" },
      { label: "Netlify", href: "netlify.html" },
    ],
  },
  {
    title: "Reference",
    items: [
      { label: "Commands", href: "commands.html" },
      { label: "Configuration", href: "configuration.html" },
    ],
  },
  {
    title: "Understand",
    items: [
      { label: "How it works", href: "how-it-works.html" },
      { label: "Limits", href: "limits.html" },
    ],
  },
  {
    title: "Help",
    items: [
      { label: "FAQ", href: "faq.html" },
      { label: "Troubleshooting", href: "troubleshooting.html" },
    ],
  },
];

const LABELS = {
  sh: "shell",
  bash: "shell",
  console: "console",
  json: "json",
  ts: "typescript",
  text: "text",
  diff: "diff",
};

const RULES = {
  sh: [
    { cls: "tok-com", re: "#[^\\n]*" },
    { cls: "tok-str", re: "'[^'\\n]*'|\"(?:[^\"\\\\\\n]|\\\\.)*\"" },
    { cls: "tok-flag", re: "(?<![\\w-])--?[A-Za-z][\\w-]*" },
    {
      cls: "tok-cmd",
      re: "(?<![\\w./-])(?:busterxd|npm|npx|node|git|curl|mkdir|cd|echo|chmod|export|sudo)(?![\\w-])",
    },
    { cls: "tok-num", re: "\\b\\d[\\d.]*\\b" },
  ],
  json: [
    { cls: "tok-key", re: "\"(?:[^\"\\\\]|\\\\.)*\"(?=\\s*:)" },
    { cls: "tok-str", re: "\"(?:[^\"\\\\]|\\\\.)*\"" },
    { cls: "tok-num", re: "-?\\b\\d+(?:\\.\\d+)?\\b" },
    { cls: "tok-kw", re: "\\b(?:true|false|null)\\b" },
  ],
  ts: [
    { cls: "tok-com", re: "//[^\\n]*|/\\*[\\s\\S]*?\\*/" },
    { cls: "tok-str", re: "'[^'\\n]*'|\"(?:[^\"\\\\\\n]|\\\\.)*\"|`[^`]*`" },
    {
      cls: "tok-kw",
      re: "\\b(?:const|let|var|function|async|await|return|if|else|for|of|in|new|class|import|export|from|type|interface|extends|implements|throw|try|catch|finally|switch|case|break|continue|default|readonly|private|public|protected|void|null|undefined|true|false|this|typeof|instanceof|as|satisfies)\\b",
    },
    { cls: "tok-num", re: "\\b\\d[\\d.]*\\b" },
  ],
};

RULES.console = RULES.sh;
RULES.bash = RULES.sh;

function escapeHtml(value) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function highlight(code, lang) {
  const rules = RULES[lang];
  if (!rules) return escapeHtml(code);
  const source = rules.map((rule, index) => `(?<g${index}>${rule.re})`).join("|");
  const pattern = new RegExp(source, "gm");
  let output = "";
  let last = 0;
  let match;
  while ((match = pattern.exec(code)) !== null) {
    if (match.index > last) output += escapeHtml(code.slice(last, match.index));
    let cls = "";
    for (let index = 0; index < rules.length; index += 1) {
      if (match.groups[`g${index}`] !== undefined) {
        cls = rules[index].cls;
        break;
      }
    }
    output += `<span class="${cls}">${escapeHtml(match[0])}</span>`;
    last = match.index + match[0].length;
    if (match[0].length === 0) pattern.lastIndex += 1;
  }
  return output + escapeHtml(code.slice(last));
}

function currentFile() {
  const last = location.pathname.split("/").pop() || "";
  return last.includes(".") ? last : "index.html";
}

function slugify(text, seen) {
  let slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!slug) slug = "section";
  let unique = slug;
  let n = 2;
  while (seen.has(unique)) {
    unique = `${slug}-${n}`;
    n += 1;
  }
  seen.add(unique);
  return unique;
}

function renderSidebar() {
  const nav = document.getElementById("sidebar-nav");
  if (!nav) return;
  const current = currentFile();
  for (const group of NAV) {
    const section = document.createElement("section");
    section.className = "nav-group";
    const title = document.createElement("p");
    title.className = "nav-group-title";
    title.textContent = group.title;
    const list = document.createElement("ul");
    for (const item of group.items) {
      const li = document.createElement("li");
      const link = document.createElement("a");
      link.className = "nav-link";
      link.href = item.href;
      link.textContent = item.label;
      if (item.href === current) link.setAttribute("aria-current", "page");
      li.append(link);
      list.append(li);
    }
    section.append(title, list);
    nav.append(section);
  }
}

function pagerLink(label, item, className) {
  const link = document.createElement("a");
  link.href = item.href;
  link.className = className;
  const small = document.createElement("span");
  small.className = "pager-label";
  small.textContent = label;
  const title = document.createElement("span");
  title.className = "pager-title";
  title.textContent = item.label;
  link.append(small, title);
  return link;
}

function renderPager() {
  const pager = document.getElementById("pager");
  if (!pager) return;
  const items = NAV.flatMap((group) => group.items);
  const index = items.findIndex((item) => item.href === currentFile());
  if (index === -1) {
    pager.hidden = true;
    return;
  }
  const previous = items[index - 1];
  const next = items[index + 1];
  if (previous) pager.append(pagerLink("Previous", previous, "prev"));
  if (next) pager.append(pagerLink("Next", next, "next"));
  if (!previous && !next) pager.hidden = true;
}

function setupNav() {
  const button = document.getElementById("nav-toggle");
  const backdrop = document.getElementById("sidebar-backdrop");
  const sidebar = document.getElementById("sidebar");
  if (!button || !backdrop || !sidebar) return;

  const setOpen = (open) => {
    document.body.classList.toggle("nav-open", open);
    button.setAttribute("aria-expanded", String(open));
    backdrop.hidden = !open;
  };

  button.addEventListener("click", () => setOpen(!document.body.classList.contains("nav-open")));
  backdrop.addEventListener("click", () => setOpen(false));
  sidebar.addEventListener("click", (event) => {
    if (event.target.closest("a")) setOpen(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") setOpen(false);
  });
  window.addEventListener("resize", () => {
    if (window.innerWidth > 900) setOpen(false);
  });
}

function setupTheme() {
  const button = document.getElementById("theme-toggle");
  if (!button) return;
  button.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("busterxd-theme", next);
    } catch {
      /* storage can be blocked */
    }
  });
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

function enhanceCode() {
  document.querySelectorAll(".prose pre > code").forEach((code) => {
    const pre = code.parentElement;
    if (!pre || !pre.parentElement) return;
    const lang = (code.className.match(/language-([\w-]+)/) || [])[1] || "text";
    const raw = code.textContent.replace(/^\n/, "").replace(/\s+$/, "");
    code.innerHTML = highlight(raw, lang);

    if (pre.closest(".terminal")) return;

    const wrapper = document.createElement("div");
    wrapper.className = "code";
    const head = document.createElement("div");
    head.className = "code-head";
    const label = document.createElement("span");
    label.textContent = LABELS[lang] || lang;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "copy-btn";
    button.textContent = "Copy";
    button.addEventListener("click", async () => {
      const ok = await copyText(raw);
      button.textContent = ok ? "Copied" : "Failed";
      button.classList.toggle("copied", ok);
      window.setTimeout(() => {
        button.textContent = "Copy";
        button.classList.remove("copied");
      }, 1600);
    });
    head.append(label, button);

    pre.replaceWith(wrapper);
    wrapper.append(head, pre);
  });
}

function wrapTables() {
  document.querySelectorAll(".prose table").forEach((table) => {
    if (table.parentElement && table.parentElement.classList.contains("table-wrap")) return;
    const wrapper = document.createElement("div");
    wrapper.className = "table-wrap";
    table.replaceWith(wrapper);
    wrapper.append(table);
  });
}

function buildToc() {
  const toc = document.getElementById("toc");
  const list = document.getElementById("toc-list");
  if (!toc || !list) return;
  const headings = [...document.querySelectorAll(".prose h2, .prose h3")].filter(
    (heading) => !heading.closest(".cards"),
  );
  if (headings.length < 2) {
    toc.hidden = true;
    return;
  }

  const seen = new Set();
  for (const heading of headings) {
    if (!heading.id) heading.id = slugify(heading.textContent, seen);
    else seen.add(heading.id);
    const li = document.createElement("li");
    li.className = `depth-${heading.tagName.slice(1)}`;
    const link = document.createElement("a");
    link.href = `#${heading.id}`;
    link.textContent = heading.textContent;
    li.append(link);
    list.append(li);
  }

  const links = [...list.querySelectorAll("a")];
  let ticking = false;
  const update = () => {
    ticking = false;
    let current = null;
    for (const heading of headings) {
      if (heading.getBoundingClientRect().top <= 120) current = heading;
      else break;
    }
    for (const link of links) {
      link.classList.toggle("active", current !== null && link.hash === `#${current.id}`);
    }
  };
  window.addEventListener(
    "scroll",
    () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(update);
    },
    { passive: true },
  );
  update();
}

let searchIndex = null;

function loadSearchIndex() {
  if (searchIndex) return Promise.resolve(searchIndex);
  const items = NAV.flatMap((group) => group.items);
  return Promise.all(
    items.map(async (item) => {
      try {
        const response = await fetch(item.href, { headers: { Accept: "text/html" } });
        if (!response.ok) return null;
        const doc = new DOMParser().parseFromString(await response.text(), "text/html");
        const heading = doc.querySelector(".prose h1");
        const sections = [...doc.querySelectorAll(".prose h2, .prose h3")].map((node) => ({
          text: node.textContent.trim(),
          anchor: node.id,
        }));
        return { ...item, title: heading ? heading.textContent.trim() : item.label, sections };
      } catch {
        return null;
      }
    }),
  ).then((pages) => {
    searchIndex = pages.filter(Boolean);
    return searchIndex;
  });
}

function setupSearch() {
  const modal = document.getElementById("search-modal");
  const trigger = document.getElementById("search-trigger");
  const input = document.getElementById("search-input");
  const results = document.getElementById("search-results");
  if (!modal || !trigger || !input || !results) return;

  let entries = [];
  let active = 0;
  let loading = false;
  let lastFocus = null;

  const open = () => {
    lastFocus = document.activeElement;
    modal.hidden = false;
    document.body.style.overflow = "hidden";
    input.value = "";
    input.focus();
    render("");
    if (!searchIndex) {
      loading = true;
      render("");
      loadSearchIndex()
        .then(() => {
          loading = false;
          render(input.value);
        })
        .catch(() => {
          loading = false;
          render(input.value);
        });
    }
  };

  const close = () => {
    modal.hidden = true;
    document.body.style.overflow = "";
    if (lastFocus && typeof lastFocus.focus === "function") lastFocus.focus();
  };

  const highlightActive = () => {
    results.querySelectorAll(".search-result").forEach((node, index) => {
      node.setAttribute("aria-selected", String(index === active));
    });
    const selected = results.querySelector(`.search-result[aria-selected="true"]`);
    if (selected) selected.scrollIntoView({ block: "nearest" });
  };

  const render = (query) => {
    results.textContent = "";
    entries = [];
    if (loading) {
      const li = document.createElement("li");
      li.className = "search-empty";
      li.textContent = "Indexing pages…";
      results.append(li);
      return;
    }
    if (!searchIndex) {
      const li = document.createElement("li");
      li.className = "search-empty";
      li.textContent = "Search is unavailable. Open these docs over http:// or https://.";
      results.append(li);
      return;
    }

    const needle = query.trim().toLowerCase();
    for (const page of searchIndex) {
      if (!needle) {
        entries.push({ href: page.href, page: page.label, title: page.title });
        continue;
      }
      if (page.title.toLowerCase().includes(needle) || page.label.toLowerCase().includes(needle)) {
        entries.push({ href: page.href, page: page.label, title: page.title });
      }
      for (const section of page.sections) {
        if (section.text.toLowerCase().includes(needle)) {
          entries.push({
            href: `${page.href}${section.anchor ? `#${section.anchor}` : ""}`,
            page: page.label,
            title: section.text,
          });
        }
      }
    }
    entries = entries.slice(0, 16);
    active = 0;

    if (entries.length === 0) {
      const li = document.createElement("li");
      li.className = "search-empty";
      li.textContent = `No matches for “${query.trim()}”.`;
      results.append(li);
      return;
    }

    entries.forEach((entry, index) => {
      const li = document.createElement("li");
      const link = document.createElement("a");
      link.className = "search-result";
      link.href = entry.href;
      link.setAttribute("aria-selected", String(index === 0));
      const page = document.createElement("span");
      page.className = "result-page";
      page.textContent = entry.page;
      const title = document.createElement("span");
      title.className = "result-title";
      title.textContent = entry.title;
      link.append(page, title);
      li.append(link);
      results.append(li);
    });
  };

  trigger.addEventListener("click", open);
  input.addEventListener("input", () => render(input.value));

  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (entries.length === 0) return;
      active = (active + (event.key === "ArrowDown" ? 1 : -1) + entries.length) % entries.length;
      highlightActive();
    } else if (event.key === "Enter") {
      if (entries[active]) location.href = entries[active].href;
    } else if (event.key === "Escape") {
      close();
    }
  });

  modal.addEventListener("click", (event) => {
    if (event.target === modal) close();
  });

  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      if (modal.hidden) open();
      else close();
    } else if (event.key === "Escape" && !modal.hidden) {
      close();
    }
  });
}

renderSidebar();
renderPager();
setupNav();
setupTheme();
enhanceCode();
wrapTables();
buildToc();
setupSearch();
