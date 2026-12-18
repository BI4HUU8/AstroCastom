/*
 * compon.js — екран адмінки «Дизайн → Компоненти» (редактор стилів і HTML блоків, превʼю).
 * Підвантажується з admin.html динамічно (import()) при першому відкритті «Компонентів».
 * Спільні змінні й функції адмінки приходять через ctx.
 */
export default function initComponents(ctx) {
	const { $, h, bs, C, D, S, esc, ic, toast, touchComp, uniq, blockByName, sortedBlocks, pagesUsing,
		renderFrame, themeCSS, themeDecls, pageHTML, siteHeader, siteFooter, SITE_CSS, resetPHI } = ctx;

	/* ---------- редактор правил (дерево з components.json) ---------- */
	const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
	const toPicker = (v) => {
		let x = v.slice(1);
		if (x.length === 3) x = [...x].map((c) => c + c).join("");
		return { rgb: "#" + x.slice(0, 6), a: x.slice(6) };
	};
	/** Кольорові частини значення: одинарний hex або light-dark(hex, hex). */
	function colorParts(v) {
		v = String(v).trim();
		if (HEX.test(v)) return { parts: [v], build: ([a]) => a };
		const m = /^light-dark\(\s*(#[0-9a-f]{3,8})\s*,\s*(#[0-9a-f]{3,8})\s*\)$/i.exec(v);
		if (m && HEX.test(m[1]) && HEX.test(m[2])) return { parts: [m[1], m[2]], build: ([a, b]) => `light-dark(${a}, ${b})` };
		return null;
	}
	const xBtn = (title, onclick) => h("button", { type: "button", className: "btn btn-ghost btn-sm btn-icon x", title, innerHTML: ic("x", "i-sm"), onclick });

	function declRow(styleName, node, prop) {
		const row = h("div", { className: "decl" });
		const draw = () => {
			row.replaceChildren();
			const val = node.decls[prop] ?? "";
			const name = h("input", { type: "text", value: prop, title: "Назва властивості" });
			const valIn = h("input", { type: "text", value: val });
			const cp = colorParts(val);
			const swatches = (cp ? cp.parts : []).map((part, i) => {
				const { rgb, a } = toPicker(part);
				return h("input", {
					type: "color", value: rgb, title: cp.parts.length > 1 ? (i ? "темна тема" : "світла тема") : "колір",
					oninput(e) {
						cp.parts[i] = e.target.value + a;
						valIn.value = cp.build(cp.parts);
						bs.setDecl(node, prop, valIn.value);
						touchComp();
					},
				});
			});
			valIn.oninput = () => { bs.setDecl(node, prop, valIn.value); touchComp(); };
			valIn.onchange = draw; // оновити свотчі
			name.onchange = () => { // перейменування зі збереженням порядку
				const nn = name.value.trim();
				if (!nn || nn === prop) return;
				node.decls = Object.fromEntries(Object.entries(node.decls).map(([k, v]) => [k === prop ? nn : k, v]));
				prop = nn;
				bs.rebuild(styleName);
				touchComp();
			};
			row.append(name, h("div", { className: "v" }, valIn, ...swatches), xBtn("Видалити властивість", () => { bs.setDecl(node, prop, null); row.remove(); touchComp(); }));
		};
		draw();
		return row;
	}

	function declsBox(styleName, node) {
		const box = h("div");
		for (const prop of Object.keys(node.decls)) box.append(declRow(styleName, node, prop));
		const add = h("button", {
			type: "button", className: "btn btn-ghost btn-sm", innerHTML: `${ic("plus", "i-sm")} властивість`,
			onclick() {
				const n = h("input", { type: "text", placeholder: "property" });
				const v = h("input", { type: "text", placeholder: "value" });
				const row = h("div", { className: "decl" }, n, h("div", { className: "v" }, v), h("span"));
				const commit = () => {
					const p = n.value.trim();
					if (!p || !v.value.trim()) return;
					bs.setDecl(node, p, v.value.trim());
					touchComp();
					row.replaceWith(declRow(styleName, node, p));
				};
				n.onchange = v.onchange = commit;
				box.insertBefore(row, tools);
				n.focus();
			},
		});
		const tools = h("div", { className: "tools" }, add);
		box.append(tools);
		return box;
	}

	function nodesView(styleName, nodes, refresh) {
		const box = h("div");
		for (const node of nodes) {
			if (node.type === "comment") { box.append(h("div", { className: "cm", textContent: "/* " + node.text + " */" })); continue; }
			if (node.type === "style") {
				const sel = h("input", { type: "text", value: node.selector, onchange() { bs.setSelector(node, sel.value); touchComp(); } });
				const del = xBtn("Видалити правило", () => {
					if (!confirm("Видалити правило " + node.selector + "?")) return;
					bs.removeRule(styleName, node);
					touchComp();
					refresh();
				});
				box.append(h("div", { className: "rule" }, h("div", { className: "sel" }, sel, del), declsBox(styleName, node)));
			} else if (node.type === "layer" || node.type === "media" || node.type === "supports") {
				const cond = h("input", {
					type: "text", value: node.type === "layer" ? node.name : node.condition, disabled: node.type === "layer",
					onchange() { bs.setCondition(styleName, node, cond.value); touchComp(); },
				});
				const add = h("button", {
					type: "button", className: "btn btn-ghost btn-sm", innerHTML: `${ic("plus", "i-sm")} правило`,
					onclick() {
						const s = prompt("Селектор нового правила:");
						if (!s) return;
						bs.addRule(styleName, node, s.trim(), {});
						touchComp();
						refresh();
					},
				});
				box.append(h("div", { className: "grp" }, h("div", { className: "hd" }, "@" + node.type, cond, add), nodesView(styleName, node.rules, refresh)));
			} else if (node.type === "keyframes") {
				box.append(h("div", { className: "grp" }, h("div", { className: "hd" }, "@keyframes " + node.name),
					...node.frames.map((f) => h("div", { className: "rule" }, h("b", { className: "mono", textContent: f.selector }), declsBox(styleName, f)))));
			}
		}
		return box;
	}

	function styleView(name, open = false) {
		const s = C.styles[name];
		if (!s) return h("p", { className: "hint", textContent: `Стиль «${name}» не знайдено` });
		const d = h("details", { className: "st", open }, h("summary", {}, name, h("small", { textContent: `${s.group} · ${s.classes.slice(0, 4).join(" ")}${s.classes.length > 4 ? " …" : ""}` })));
		const body = h("div", { className: "body" });
		const refresh = () => body.replaceChildren(nodesView(name, s.rules, refresh));
		d.addEventListener("toggle", () => { if (d.open && !body.hasChildNodes()) refresh(); });
		if (open) refresh();
		d.append(body);
		return d;
	}

	function tokensView() {
		const node = bs.tokenNode;
		const over = themeDecls();
		const filter = h("input", { className: "input input-sm", placeholder: "Фільтр: color, radius, font…", style: "margin-bottom:8px" });
		const list = h("div");
		const draw = () => {
			list.replaceChildren();
			const q = filter.value.trim();
			for (const prop of Object.keys(node.decls)) {
				if (!prop.startsWith("--") || !prop.includes(q)) continue;
				const r = declRow("tokens", node, prop);
				if (over[prop]) { r.classList.add("themed"); r.title = `«Тема сайту» перекриває: ${over[prop]}`; }
				list.append(r);
			}
		};
		filter.oninput = draw;
		draw();
		return h("div", {}, filter, list);
	}

	function htmlEditor(b) {
		const ta = h("textarea", { className: "textarea code-area html-area", value: b.html, spellcheck: false });
		let t;
		ta.oninput = () => {
			clearTimeout(t);
			t = setTimeout(() => { b.html = ta.value; touchComp(); cxRender(b.label || b.name, b.html, [...C.globalStyles, ...b.styles]); }, 300);
		};
		return h("div", {}, h("p", { className: "hint", style: "margin:0 0 8px", textContent: "Розмітка блоку для превʼю й експорту. Картинки — шляхи з медіатеки (media/…)." }), ta);
	}

	/* ---------- екран «Компоненти» ---------- */
	function viewComponents() {
		return `<div class="cx">
			<nav class="cx-nav" id="cx-nav" aria-label="Компоненти й стилі"></nav>
			<section class="cx-ed" id="cx-ed"></section>
			<section class="cx-prev">
				<div class="cx-bar"><b id="cx-title"></b><span style="flex:1"></span>
					<label class="check-row" style="font-size:12.5px" title="Накласти кольори й шрифти з «Тема сайту»"><input type="checkbox" class="checkbox" id="cx-theme" ${S.cxTheme ? "checked" : ""}> тема сайту</label>
					<select class="select select-sm" id="cx-scheme" style="width:100px"><option value="light">світла</option><option value="dark">темна</option></select>
					<select class="select select-sm" id="cx-width" style="width:90px"><option value="100%">авто</option><option value="1280px">1280</option><option value="768px">768</option><option value="390px">390</option></select>
					<button class="btn btn-ghost btn-sm btn-icon" id="cx-open" title="Відкрити в новій вкладці">${ic("external", "i-sm")}</button>
				</div>
				<div class="cx-stage"><iframe id="cx-frame" title="Попередній перегляд"></iframe></div>
			</section></div>`;
	}

	let cxLast = null; // { title, html, styles, bare, css } — для «Відкрити в новій вкладці»
	function cxRender(title, html, styles, { bare = false, css = "" } = {}) {
		const frame = $("#cx-frame");
		if (!frame) return;
		cxLast = { title, html, styles, bare, css };
		$("#cx-title").textContent = title;
		frame.style.width = S.cxWidth;
		renderFrame(frame, html, styles, { scheme: S.cxScheme, theme: S.cxTheme, bare, css });
	}

	/* Превʼю «chrome»-стилів: шапка, верхня смуга, підвал — та сама розмітка, що й в експорті */
	const CHROME_PART = { "skip-link": "header", topbar: "header", header: "header", footer: "footer", "theme-switcher": "footer" };
	const CHROME_JS = (SC = "script") => `<${SC}>(() => {
		const b = document.querySelector(".nav__menu-btn"), p = document.getElementById("nav-panel");
		if (b && p) b.addEventListener("click", () => { const o = b.getAttribute("aria-expanded") !== "true"; b.setAttribute("aria-expanded", String(o)); p.hidden = !o; });
		document.querySelectorAll("[data-theme-set]").forEach((x) => x.addEventListener("click", () => {
			const t = x.dataset.themeSet, r = document.documentElement;
			r.classList.remove("light", "dark");
			r.classList.add(t === "system" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : t);
			document.querySelectorAll("[data-theme-set]").forEach((y) => y.setAttribute("aria-pressed", String(y === x)));
		}));
	})();</${SC}>`;
	function chromePreview(name) {
		const part = CHROME_PART[name];
		if (!part) return null;
		resetPHI();
		const ctx = { prefix: "", scripts: new Set(), hasCart: true };
		const filler = `<main id="main" class="page-blocks"><section class="wrap sec"><p class="eyebrow">Превʼю</p><h1 class="display d3">${esc(D.site.title || "Сайт")}</h1><p class="lead">${part === "header" ? "Шапка сайту: логотип, меню «primary», кошик і верхня смуга з «Тема сайту». На вузькій ширині з'являється кнопка мобільного меню." : "Підвал сайту: службова сторінка «footer», меню footer_product / footer_company / footer_support, соцмережі й перемикач теми."}</p></section></main>`;
		const html = part === "header"
			? `<a class="skip-link" href="#main">Перейти до вмісту</a>${siteHeader(ctx)}${filler}`
			: `${filler}${siteFooter(ctx)}`;
		return { title: part === "header" ? "Шапка сайту (header, topbar)" : "Підвал сайту (footer)", html: html + [...ctx.scripts].join("\n") + CHROME_JS(), styles: Object.keys(C.styles), opts: { bare: true, css: SITE_CSS } };
	}

	function mountComponents([kind, name] = []) {
		const id = kind === "tokens" || kind === "global" ? kind
			: kind === "block" && blockByName(name) ? "b:" + name
			: kind === "style" && C.styles[name] ? "s:" + name : null;
		if (!id) {
			location.replace("#/components/block/" + (blockByName("hero") || sortedBlocks()[0]).name);
			return;
		}
		const globals = C.globalStyles;
		const used = new Set(C.blocks.flatMap((b) => b.styles));
		const others = Object.keys(C.styles).filter((n) => !used.has(n) && !globals.includes(n));

		/* навігація */
		const nav = $("#cx-nav");
		const link = (href, label, small, on) => h("a", { href, className: on ? "on" : "" }, h("span", { textContent: label, title: label }), small != null ? h("small", { textContent: small }) : null);
		nav.append(
			h("input", {
				className: "input input-sm", placeholder: "Пошук…", type: "search",
				oninput(e) {
					const q = e.target.value.trim().toLowerCase();
					nav.querySelectorAll("a").forEach((a) => (a.hidden = !!q && !a.textContent.toLowerCase().includes(q)));
				},
			}),
			h("h3", { textContent: "Тема" }),
			link("#/components/tokens", "Змінні :root", "tokens", id === "tokens"),
			link("#/components/global", "Глобальні стилі", globals.length, id === "global"),
			h("h3", { textContent: `Блоки · ${C.blocks.length}` }),
			...sortedBlocks().map((b) => link("#/components/block/" + b.name, b.label || b.name, b.name, id === "b:" + b.name)),
			h("h3", { textContent: "Решта (chrome, legacy…)" }),
			...others.map((n) => link("#/components/style/" + n, n, C.styles[n].group, id === "s:" + n)),
		);
		nav.querySelector("a.on")?.scrollIntoView({ block: "center" });

		/* редактор + превʼю */
		const ed = $("#cx-ed");
		const showcase = blockByName("cards") || sortedBlocks()[0];
		if (id === "tokens") {
			ed.append(
				h("h2", { textContent: "Змінні :root" }),
				h("p", { className: "hint", innerHTML: `Кольори, шрифти, розміри й відступи всіх компонентів (стиль <span class="tag">tokens</span>). Значення з <a href="#/theme"><u>Тема сайту</u></a> накладаються поверх — такі змінні виділено.` }),
				tokensView(),
			);
			cxRender(`Токени · ${showcase.label || showcase.name}`, showcase.html, [...globals, ...showcase.styles]);
		} else if (id === "global") {
			ed.append(h("h2", { textContent: "Глобальні стилі" }), h("p", { className: "hint", textContent: "Підключаються до кожного блоку: скидання, токени, базова типографіка, ритм." }), ...globals.map((n) => styleView(n)));
			const b = blockByName("hero") || showcase;
			cxRender(`Глобальні · ${b.label || b.name}`, b.html, [...globals, ...b.styles]);
		} else if (id.startsWith("b:")) {
			const b = blockByName(id.slice(2));
			const usedOn = b.type ? pagesUsing(b.type) : [];
			ed.append(
				h("h2", {}, b.label || b.name, h("span", { className: "tag", textContent: b.name })),
				h("p", { className: "hint", innerHTML: `${b.type ? `Тип блоку <span class="tag">${esc(b.type)}</span> · ` : ""}&lt;${esc(b.tag)}&gt; · стилів: ${b.styles.length}` }),
			);
			if (usedOn.length) ed.append(h("div", { className: "used-on" }, h("span", { className: "hint", style: "margin:0", textContent: "На сторінках:" }), ...usedOn.map((p) => h("a", { className: "tag", href: `#/content/pages/${p.id}`, textContent: p.title }))));
			const tabs = h("div", { className: "tabs" });
			const body = h("div");
			const show = (t) => {
				S.cxTab = t;
				tabs.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x.value === t));
				body.replaceChildren(t === "html" ? htmlEditor(b) : h("div", {}, ...b.styles.map((n, i) => styleView(n, n === b.name || i === b.styles.length - 1))));
			};
			for (const [t, label] of [["styles", "Стилі"], ["html", "HTML"]]) tabs.append(h("button", { type: "button", className: "tab", value: t, textContent: label, onclick: () => show(t) }));
			ed.append(tabs, body);
			show(S.cxTab);
			cxRender(b.label || b.name, b.html, [...globals, ...b.styles]);
		} else {
			const n = id.slice(2);
			const s = C.styles[n];
			ed.append(h("h2", { textContent: n }), h("p", { className: "hint", textContent: `Група ${s.group} · шари ${s.layers.join(", ")}` }), styleView(n, true));
			const cp = chromePreview(n);
			if (cp) cxRender(cp.title, cp.html, cp.styles, cp.opts);
			else { cxLast = null; $("#cx-title").textContent = "Немає превʼю: стиль не використовується блоками"; }
		}

		/* панель превʼю */
		const scheme = $("#cx-scheme"), width = $("#cx-width");
		scheme.value = S.cxScheme;
		width.value = S.cxWidth;
		scheme.onchange = () => {
			S.cxScheme = scheme.value;
			localStorage.setItem("cx-scheme", S.cxScheme);
			const doc = $("#cx-frame").contentDocument;
			doc.documentElement.className = S.cxScheme;
			doc.documentElement.style.colorScheme = S.cxScheme;
		};
		width.onchange = () => { S.cxWidth = width.value; $("#cx-frame").style.width = S.cxWidth; };
		$("#cx-theme").onchange = (e) => {
			S.cxTheme = e.target.checked;
			$("#cx-frame")._themeSheet?.replaceSync(S.cxTheme ? themeCSS() : "");
		};
		$("#cx-open").onclick = () => {
			if (!cxLast) return toast("Тут немає превʼю", true);
			const css = bs.exportCSS(uniq(cxLast.styles)) + (cxLast.css ? "\n" + cxLast.css : "") + (S.cxTheme ? "\n" + themeCSS(true) : "");
			const html = pageHTML({ title: cxLast.title, body: cxLast.html, inlineCSS: css, base: location.href, scheme: S.cxScheme, bare: cxLast.bare });
			window.open(URL.createObjectURL(new Blob([html], { type: "text/html" })), "_blank");
		};
	}

	return { viewComponents, mountComponents };
}
