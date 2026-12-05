/* Small client-side enhancements for BlindDrop documentation:
 * theme toggle, sidebar search across pages and headings, copy buttons, active TOC. */

(() => {
  const root = document.documentElement;
  const relPrefix = document.body.dataset.relPrefix || "./";

  // Theme toggle (light / dark, defaulting to system preference)
  const themeBtn = document.getElementById("theme-toggle");
  const isDark = () => {
    const attr = root.getAttribute("data-theme");
    if (attr === "dark") return true;
    if (attr === "light") return false;
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  };
  const syncThemeLabel = () => {
    if (themeBtn) themeBtn.textContent = isDark() ? "Light" : "Dark";
  };
  syncThemeLabel();
  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      const next = isDark() ? "light" : "dark";
      root.setAttribute("data-theme", next);
      try { localStorage.setItem("blinddrop-docs-theme", next); } catch {}
      syncThemeLabel();
    });
  }

  // Copy buttons on fenced code blocks
  document.querySelectorAll("[data-copy]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const code = btn.closest(".code-block")?.querySelector("pre code")?.textContent ?? "";
      try {
        await navigator.clipboard.writeText(code);
        btn.textContent = "Copied";
        setTimeout(() => { btn.textContent = "Copy"; }, 1400);
      } catch {
        btn.textContent = "Copy failed";
        setTimeout(() => { btn.textContent = "Copy"; }, 1400);
      }
    });
  });

  // Search across page titles, summaries, and headings
  const searchInput = document.getElementById("docs-search");
  const resultsBox = document.getElementById("search-results");
  const indexEl = document.getElementById("docs-search-index");
  let index = [];
  if (indexEl) {
    try { index = JSON.parse(indexEl.textContent || "[]"); } catch { index = []; }
  }

  function renderResults(query) {
    if (!resultsBox) return;
    const q = query.trim().toLowerCase();
    if (!q) {
      resultsBox.hidden = true;
      resultsBox.innerHTML = "";
      return;
    }
    const hits = [];
    for (const page of index) {
      if (
        page.title.toLowerCase().includes(q) ||
        page.summary.toLowerCase().includes(q)
      ) {
        hits.push({
          href: `${relPrefix}${page.slug}/`,
          label: page.title,
          sub: page.summary,
        });
      }
      for (const h of page.headings) {
        if (h.title.toLowerCase().includes(q)) {
          hits.push({
            href: `${relPrefix}${page.slug}/#${h.id}`,
            label: h.title,
            sub: page.title,
          });
        }
      }
    }
    resultsBox.innerHTML = "";
    if (hits.length === 0) {
      const empty = document.createElement("div");
      empty.className = "search-empty";
      empty.textContent = "No matching sections.";
      resultsBox.appendChild(empty);
    } else {
      for (const hit of hits.slice(0, 12)) {
        const a = document.createElement("a");
        a.className = "search-hit";
        a.href = hit.href;
        const title = document.createElement("span");
        title.textContent = hit.label;
        const sub = document.createElement("span");
        sub.className = "search-hit-page";
        sub.textContent = hit.sub;
        a.append(title, sub);
        resultsBox.appendChild(a);
      }
    }
    resultsBox.hidden = false;
  }

  if (searchInput && resultsBox) {
    searchInput.addEventListener("input", () => renderResults(searchInput.value));
    searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        searchInput.value = "";
        renderResults("");
        searchInput.blur();
      }
    });
    document.addEventListener("click", (event) => {
      if (!event.target.closest(".search-wrap")) resultsBox.hidden = true;
    });
    document.addEventListener("keydown", (event) => {
      if (
        event.key === "/" &&
        !event.metaKey && !event.ctrlKey && !event.altKey &&
        document.activeElement?.tagName !== "INPUT" &&
        document.activeElement?.tagName !== "TEXTAREA"
      ) {
        event.preventDefault();
        searchInput.focus();
      }
    });
  }

  // Highlight current heading in the sticky "On this page" TOC
  const tocLinks = Array.from(document.querySelectorAll(".toc a[href^='#']"));
  if (tocLinks.length > 0 && "IntersectionObserver" in window) {
    const byId = new Map(tocLinks.map((a) => [a.getAttribute("href").slice(1), a]));
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.find((entry) => entry.isIntersecting);
        if (!visible) return;
        tocLinks.forEach((a) => a.classList.remove("active"));
        byId.get(visible.target.id)?.classList.add("active");
      },
      { rootMargin: "-72px 0px -70% 0px", threshold: 0 },
    );
    for (const id of byId.keys()) {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    }
  }
})();
