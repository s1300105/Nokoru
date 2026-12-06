// 地図：局所表示（取り込んだノードとその周り）とマクロ表示（山と点で全体）。描画は Cytoscape.js
// 位置はサーバーに保存したものをそのまま使う（動かさない）。色は「触れた時期」の1色相の濃淡、朱の輪は聞き直し。
(() => {
  if (typeof cytoscape === "undefined") return;
  const $ = (s, r = document) => r.querySelector(s);
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const AGE_TEXT = ["7日以内に触れた", "30日以内に触れた", "90日以内に触れた", "90日より前に触れた"];
  const bin = (age) => (age <= 7 ? 0 : age <= 30 ? 1 : age <= 90 ? 2 : 3);
  const instances = [];

  function theme() {
    return {
      ramp: [css("--r0"), css("--r1"), css("--r2"), css("--r3")],
      ring: css("--ring"),
      ink: css("--ink"),
      muted: css("--muted"),
      surface: css("--surface"),
      brand: css("--brand"),
      soft: css("--brand-soft"),
      softLine: css("--brand-line"),
      edge: css("--edge"),
      font: css("--font-text") || "sans-serif",
    };
  }

  function style(t, local) {
    return [
      {
        selector: "node",
        style: {
          width: "data(size)",
          height: "data(size)",
          "background-color": (n) => t.ramp[n.data("bin")],
          "border-width": 2,
          "border-color": t.surface,
          label: "data(label)",
          "font-family": t.font,
          "font-size": 13,
          "font-weight": 600,
          color: t.ink,
          "text-valign": "bottom",
          "text-margin-y": 5,
          "text-wrap": "wrap",
          "text-max-width": 120,
          "text-background-color": t.surface,
          "text-background-opacity": 0.85,
          "text-background-padding": 2,
          "text-background-shape": "roundrectangle",
          // 引いた表示では題を出さない（マクロ表示は山と点）。拡大すると題が出る
          "min-zoomed-font-size": local ? 0 : 9,
        },
      },
      { selector: "node.decision", style: { shape: "round-diamond" } },
      { selector: "node.concept", style: { shape: "ellipse" } },
      { selector: "node.reask", style: { "border-width": 3.5, "border-color": t.ring } },
      { selector: "node.focus", style: { "underlay-color": t.ring, "underlay-opacity": 0.18, "underlay-padding": 8, "underlay-shape": "ellipse" } },
      {
        selector: "node.mountain",
        style: {
          shape: "round-rectangle",
          "background-color": t.soft,
          "background-opacity": 0.55,
          "border-width": 1,
          "border-color": t.softLine,
          padding: local ? 16 : 26,
          label: "data(label)",
          "font-family": t.font,
          "font-size": local ? 12 : 22,
          "font-weight": 700,
          color: t.muted,
          "text-valign": "top",
          "text-halign": "center",
          "text-margin-y": -6,
          "text-background-opacity": 0,
          "min-zoomed-font-size": 0,
        },
      },
      {
        selector: "edge",
        style: {
          width: 2,
          "line-color": t.edge,
          "curve-style": "bezier",
          "target-arrow-color": t.edge,
          "target-arrow-shape": "none",
          label: "data(type)",
          "font-family": t.font,
          "font-size": 10,
          color: t.muted,
          "text-background-color": t.surface,
          "text-background-opacity": 0.9,
          "text-background-padding": 2,
          "min-zoomed-font-size": local ? 8 : 10,
        },
      },
      { selector: "edge.directed", style: { "target-arrow-shape": "triangle", "arrow-scale": 0.9 } },
      { selector: "edge.proposed", style: { "line-style": "dashed", "line-dash-pattern": [5, 4], opacity: 0.7 } },
      { selector: ".dim", style: { opacity: 0.12, "text-opacity": 0 } },
      { selector: "node.mountain.dim", style: { opacity: 0.35, "text-opacity": 1 } },
      { selector: "node:selected", style: { "underlay-color": t.brand, "underlay-opacity": 0.2, "underlay-padding": 9, "underlay-shape": "ellipse" } },
    ];
  }

  function elements(data, focus) {
    const els = [];
    for (const m of data.mountains) {
      els.push({ group: "nodes", data: { id: `m${m.id}`, label: m.name + (m.namedByUser ? "" : "（仮）") }, classes: "mountain" });
    }
    for (const n of data.nodes) {
      const isFocus = focus.includes(n.id);
      els.push({
        group: "nodes",
        data: { id: `n${n.id}`, parent: `m${n.mountain}`, label: n.title, bin: bin(n.age), size: isFocus ? 32 : 26, info: n },
        position: { x: n.x, y: n.y },
        classes: [n.kind === "判断" ? "decision" : "concept", n.reasks ? "reask" : "", isFocus ? "focus" : ""].join(" "),
      });
    }
    for (const e of data.edges) {
      els.push({
        group: "edges",
        data: { id: `e${e.id}`, source: `n${e.a}`, target: `n${e.b}`, type: e.type },
        classes: [e.status, e.type === "前提" || e.type === "具体例" ? "directed" : ""].join(" "),
      });
    }
    return els;
  }

  // ホバーで出す小さな説明（ノードの題・触れた時期・聞き直し）
  function tooltip(cy, container) {
    const tip = document.createElement("div");
    tip.className = "graph-tip";
    tip.hidden = true;
    container.appendChild(tip);
    cy.on("mouseover", "node[info]", (e) => {
      const n = e.target.data("info");
      tip.replaceChildren();
      const b = document.createElement("b");
      b.textContent = n.title;
      const s = document.createElement("span");
      s.textContent = `${n.kind}・${AGE_TEXT[bin(n.age)]}${n.reasks ? `・聞き直し${n.reasks}回` : ""}`;
      tip.append(b, s);
      const p = e.target.renderedPosition();
      tip.style.left = `${p.x}px`;
      tip.style.top = `${p.y - e.target.renderedHeight() / 2 - 8}px`;
      tip.hidden = false;
      container.style.cursor = "pointer";
    });
    cy.on("mouseout", "node[info]", () => {
      tip.hidden = true;
      container.style.cursor = "";
    });
    cy.on("viewport", () => (tip.hidden = true));
  }

  async function mount(container, { local }) {
    const focus = (container.dataset.focus || "").split(",").map(Number).filter(Boolean);
    const url = local ? `/api/graph?focus=${focus.join(",")}` : "/api/graph";
    const data = await fetch(url).then((r) => r.json());
    if (!data.ok || !data.nodes.length) {
      container.hidden = true;
      return;
    }
    const cy = cytoscape({
      container,
      elements: elements(data, focus),
      style: style(theme(), local),
      layout: { name: "preset", fit: true, padding: local ? 20 : 40 },
      autoungrabify: true, // 位置は保つ（ドラッグで動かさない）
      boxSelectionEnabled: false,
      userZoomingEnabled: !local,
      userPanningEnabled: !local,
      minZoom: 0.15,
      maxZoom: 2.5,
    });
    // 局所表示でノードが少ないときに大きくなりすぎないようにする
    if (local && cy.zoom() > 1.5) {
      cy.zoom(1.5);
      cy.center();
    }
    tooltip(cy, container);
    instances.push({ cy, local });

    if (local) {
      // 局所表示：タップでノードを開く
      cy.on("tap", "node[info]", (e) => (location.href = `/nodes/${e.target.data("info").id}`));
      return;
    }

    // マクロ表示：タップでそのノードと周りに寄る（局所表示につながる）
    const panel = $(".map-focus");
    cy.on("tap", "node[info]", (e) => {
      const node = e.target;
      const near = node.closedNeighborhood();
      cy.elements().addClass("dim");
      near.removeClass("dim");
      near.nodes().parents().removeClass("dim");
      showPanel(panel, node.data("info"), near.nodes("[info]").length - 1);
      fitAbove(cy, near, panel && !panel.hidden ? panel.offsetHeight + 12 : 0);
    });
    cy.on("tap", (e) => {
      if (e.target === cy) {
        cy.elements().removeClass("dim");
        applyFilters(cy);
        if (panel) panel.hidden = true;
      }
    });
    container.closest(".map-stage")?.addEventListener("click", (ev) => {
      const b = ev.target instanceof Element ? ev.target.closest("[data-zoom]") : null;
      if (!b) return;
      const z = b.dataset.zoom;
      if (z === "fit") cy.animate({ fit: { eles: cy.elements(), padding: 40 } }, { duration: 250 });
      else cy.zoom({ level: cy.zoom() * (z === "in" ? 1.4 : 1 / 1.4), renderedPosition: { x: container.clientWidth / 2, y: container.clientHeight / 2 } });
    });
    const filters = $(".map-filters");
    filters?.addEventListener("change", () => {
      if (panel) panel.hidden = true;
      cy.elements().removeClass("dim");
      applyFilters(cy);
    });
    // 一覧の山のリンクなどから #m3 で来たら、その山に寄る
    const m = location.hash.match(/^#m(\d+)$/);
    if (m && cy.$id(`m${m[1]}`).nonempty()) cy.fit(cy.$id(`m${m[1]}`), 50);
  }

  /** 下に出した説明の札に隠れないよう、札より上の空きに寄せて表示する */
  function fitAbove(cy, eles, bottom) {
    const bb = eles.boundingBox();
    const pad = 50;
    const w = cy.width();
    const h = Math.max(cy.height() - bottom, cy.height() / 2);
    const fit = Math.min((w - 2 * pad) / Math.max(bb.w, 1), (h - 2 * pad) / Math.max(bb.h, 1));
    const zoom = Math.min(cy.maxZoom(), Math.max(cy.minZoom(), fit));
    const pan = { x: w / 2 - zoom * (bb.x1 + bb.w / 2), y: h / 2 - zoom * (bb.y1 + bb.h / 2) };
    cy.animate({ zoom, pan }, { duration: 320 });
  }

  /** 絞り込み：型・AI・期間・状態。合わないものは薄くする（位置は動かさない） */
  function applyFilters(cy) {
    const form = $(".map-filters");
    if (!form) return;
    const f = Object.fromEntries(new FormData(form));
    const match = (n) =>
      (!f.kind || n.kind === f.kind) &&
      (!f.source || n.sources.includes(f.source)) &&
      (!f.period || n.age <= Number(f.period)) &&
      (!f.state ||
        (f.state === "kit" && n.kit > 0) ||
        (f.state === "star" && n.starred) ||
        (f.state === "reask" && n.reasks > 0) ||
        (f.state === "own" && n.own) ||
        (f.state === "unasked" && n.unasked));
    const off = cy.nodes("[info]").filter((n) => !match(n.data("info")));
    off.addClass("dim");
    off.connectedEdges().addClass("dim");
    cy.nodes(".mountain").forEach((m) => {
      if (m.children().every((c) => c.hasClass("dim"))) m.addClass("dim");
    });
  }

  function showPanel(panel, n, neighbors) {
    if (!panel) return;
    panel.replaceChildren();
    const kind = document.createElement("span");
    kind.className = `kind kind-${n.kind === "判断" ? "decision" : "concept"}`;
    kind.textContent = n.kind;
    const title = document.createElement("a");
    title.href = `/nodes/${n.id}`;
    title.className = "mf-title";
    title.textContent = n.title;
    const meta = document.createElement("p");
    meta.className = "mf-meta";
    const bits = [AGE_TEXT[bin(n.age)], `つながり ${neighbors}`];
    if (n.reasks) bits.push(`聞き直し ${n.reasks}回`);
    if (n.kit) bits.push(`未整理 ${n.kit}個`);
    if (n.unasked) bits.push("まだ聞いていない枠あり");
    meta.textContent = bits.join("・");
    const open = document.createElement("a");
    open.href = `/nodes/${n.id}`;
    open.className = "btn btn-sm btn-primary";
    open.textContent = "ノードを開く";
    panel.append(kind, title, meta, open);
    panel.hidden = false;
  }

  function mountAll() {
    instances.splice(0).forEach((i) => i.cy.destroy());
    document.querySelectorAll(".local-graph").forEach((el) => mount(el, { local: true }));
    document.querySelectorAll(".macro-graph").forEach((el) => mount(el, { local: false }));
  }

  mountAll();
  document.addEventListener("nokoru:refresh", mountAll);
  scheme.addEventListener("change", () => instances.forEach((i) => i.cy.style(style(theme(), i.local))));
})();
