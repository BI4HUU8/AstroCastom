/* Згенеровано адмінкою AstroCastom: тема, меню, кошик. */
(function siteRuntime() {
	const $$ = (s, r = document) => [...r.querySelectorAll(s)];
	const root = document.documentElement;
	const THEME = "site-theme", KEY = "site-cart";

	const applyTheme = (t) => {
		root.classList.remove("light", "dark");
		if (t === "light" || t === "dark") root.classList.add(t);
		$$("[data-theme-set]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.themeSet === (t || "system"))));
	};
	let saved = null;
	try { saved = localStorage.getItem(THEME); } catch (e) {}
	applyTheme(saved || "system");
	$$("[data-theme-set]").forEach((b) => b.addEventListener("click", () => {
		const t = b.dataset.themeSet;
		try { t === "system" ? localStorage.removeItem(THEME) : localStorage.setItem(THEME, t); } catch (e) {}
		applyTheme(t);
	}));

	const menuBtn = document.querySelector(".nav__menu-btn"), panel = document.getElementById("nav-panel");
	if (menuBtn && panel) {
		const set = (open) => { menuBtn.setAttribute("aria-expanded", String(open)); panel.hidden = !open; };
		menuBtn.addEventListener("click", () => set(menuBtn.getAttribute("aria-expanded") !== "true"));
		document.addEventListener("keydown", (e) => e.key === "Escape" && set(false));
		panel.addEventListener("click", (e) => e.target.closest("a") && set(false));
	}

	const SYM = { UAH: "₴", USD: "$", EUR: "€", PLN: "zł" };
	const money = (minor, cur) => (SYM[cur] || cur + " ") + (minor / 100).toLocaleString("uk-UA", { maximumFractionDigits: 2 });
	const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || "[]").filter((x) => x && x.slug && x.qty > 0); } catch (e) { return []; } };
	const save = (c) => { try { localStorage.setItem(KEY, JSON.stringify(c)); } catch (e) {} update(); };
	const cart = document.querySelector("[data-cart]");

	function renderCart() {
		if (!cart) return;
		const c = load(), L = cart.dataset;
		cart.querySelector("[data-cart-empty]").hidden = c.length > 0 || !cart.querySelector("[data-cart-done]").hidden;
		cart.querySelector("[data-cart-full]").hidden = !c.length;
		cart.querySelector("[data-cart-lines]").replaceChildren(...c.map((x, i) => {
			const row = document.createElement("div");
			row.className = "shop-cart__line";
			row.dataset.i = i;
			row.innerHTML = '<div><a class="shop-cart__title"></a><div class="shop-cart__unit-price"></div></div><div class="shop-cart__quantity"><button type="button" data-q="-1" aria-label="Менше">−</button><span class="shop-cart__quantity-value"></span><button type="button" data-q="1" aria-label="Більше">+</button></div><b class="shop-cart__line-total"></b><button type="button" class="shop-cart__remove"></button>';
			const a = row.querySelector("a");
			a.textContent = x.title;
			if (x.url) a.href = x.url;
			row.querySelector(".shop-cart__unit-price").textContent = money(x.price, x.currency) + " " + (L.each || "");
			row.querySelector(".shop-cart__quantity-value").textContent = x.qty;
			row.querySelector('[data-q="-1"]').disabled = x.qty <= 1;
			row.querySelector(".shop-cart__line-total").textContent = money(x.price * x.qty, x.currency);
			row.querySelector(".shop-cart__remove").textContent = L.remove || "×";
			return row;
		}));
		const sum = {};
		c.forEach((x) => (sum[x.currency] = (sum[x.currency] || 0) + x.price * x.qty));
		cart.querySelector("[data-cart-total]").textContent = Object.entries(sum).map(([cur, v]) => money(v, cur)).join(" + ");
	}
	function update() {
		const n = load().reduce((s, x) => s + x.qty, 0);
		$$("[data-cart-count]").forEach((el) => { el.textContent = n; el.hidden = !n; });
		renderCart();
	}

	document.addEventListener("click", (e) => {
		const b = e.target.closest("[data-add-to-cart]");
		if (b) {
			const d = b.dataset, c = load();
			const it = c.find((x) => x.slug === d.productSlug);
			if (it) it.qty++;
			else {
				const card = b.closest("article");
				c.push({ slug: d.productSlug, id: d.productId, crmId: d.productCrmId || "", title: d.productTitle, price: +d.productPriceMinor || 0, currency: d.productCurrency || "UAH", qty: 1, url: card ? (card.querySelector("a[href]") || {}).href : location.href });
			}
			save(c);
			b.dataset.label = b.dataset.label || b.textContent;
			b.textContent = "✓ У кошику";
			clearTimeout(b._t);
			b._t = setTimeout(() => (b.textContent = b.dataset.label), 1600);
			return;
		}
		const zoom = e.target.closest("[data-gallery-zoom]");
		if (zoom) {
			e.preventDefault();
			const box = zoom.closest(".product-detail") || document;
			const ths = $$("[data-gallery-thumb]", box);
			const list = ths.length
				? ths.map((t) => ({ src: t.dataset.full, alt: (t.querySelector("img") || {}).alt || "" }))
				: [{ src: zoom.getAttribute("href"), alt: (zoom.querySelector("img") || {}).alt || "" }];
			openLightbox(list, +zoom.dataset.i || 0, zoom);
			return;
		}
		const th = e.target.closest("[data-gallery-thumb]");
		if (th) {
			const box = th.closest(".product-detail"), main = box?.querySelector("[data-gallery-main]"), img = th.querySelector("img");
			if (main && img) {
				main.removeAttribute("srcset");
				main.src = th.dataset.md || img.currentSrc || img.src;
				main.alt = img.alt;
				const z = main.closest("[data-gallery-zoom]");
				if (z) { if (th.dataset.full) z.href = th.dataset.full; z.dataset.i = th.dataset.i || 0; }
				$$("[data-gallery-thumb]", box).forEach((t) => (t === th ? t.setAttribute("aria-current", "true") : t.removeAttribute("aria-current")));
			}
		}
	});

	/* Повноекранний слайдер: великі файли (до 3000 px) вантажаться лише тут, по одному */
	let lb = null, lbList = [], lbI = 0, lbBack = null, lbX = null;
	function lbShow(i) {
		lbI = (i + lbList.length) % lbList.length;
		const it = lbList[lbI], img = lb.querySelector("img");
		lb.classList.add("is-loading");
		img.onload = img.onerror = () => lb.classList.remove("is-loading");
		img.src = it.src;
		img.alt = it.alt;
		lb.querySelector(".lightbox__count").textContent = lbList.length > 1 ? lbI + 1 + " / " + lbList.length : "";
		lb.querySelectorAll(".lightbox__nav").forEach((b) => (b.hidden = lbList.length < 2));
	}
	function lbClose() {
		if (!lb || lb.hidden) return;
		lb.hidden = true;
		lb.querySelector("img").removeAttribute("src");
		root.style.overflow = "";
		if (lbBack) lbBack.focus();
	}
	function openLightbox(list, i, from) {
		if (!lb) {
			lb = document.createElement("div");
			lb.className = "lightbox";
			lb.hidden = true;
			lb.setAttribute("role", "dialog");
			lb.setAttribute("aria-modal", "true");
			lb.setAttribute("aria-label", "Фото товару");
			lb.innerHTML = '<button type="button" class="lightbox__nav lightbox__prev" aria-label="Попереднє фото">‹</button><figure class="lightbox__stage"><img alt=""></figure><button type="button" class="lightbox__nav lightbox__next" aria-label="Наступне фото">›</button><button type="button" class="lightbox__close" aria-label="Закрити">×</button><p class="lightbox__count"></p>';
			document.body.appendChild(lb);
			lb.addEventListener("click", (e) => {
				if (e.target.closest(".lightbox__prev")) lbShow(lbI - 1);
				else if (e.target.closest(".lightbox__next")) lbShow(lbI + 1);
				else if (e.target.closest(".lightbox__close") || e.target === lb || e.target.classList.contains("lightbox__stage")) lbClose();
			});
			lb.addEventListener("touchstart", (e) => (lbX = e.touches[0].clientX), { passive: true });
			lb.addEventListener("touchend", (e) => {
				if (lbX == null || lbList.length < 2) return;
				const dx = e.changedTouches[0].clientX - lbX;
				lbX = null;
				if (Math.abs(dx) > 40) lbShow(lbI + (dx < 0 ? 1 : -1));
			});
			document.addEventListener("keydown", (e) => {
				if (!lb || lb.hidden) return;
				if (e.key === "Escape") lbClose();
				else if (e.key === "ArrowLeft") lbShow(lbI - 1);
				else if (e.key === "ArrowRight") lbShow(lbI + 1);
			});
		}
		lbList = list.filter((x) => x.src);
		if (!lbList.length) return;
		lbBack = from || null;
		lb.hidden = false;
		root.style.overflow = "hidden";
		lbShow(i || 0);
		lb.querySelector(".lightbox__close").focus();
	}

	if (cart) {
		cart.addEventListener("click", (e) => {
			const row = e.target.closest(".shop-cart__line");
			if (!row) return;
			const c = load(), x = c[+row.dataset.i];
			if (!x) return;
			const qb = e.target.closest("[data-q]");
			if (qb) { x.qty = Math.max(1, x.qty + +qb.dataset.q); save(c); }
			else if (e.target.closest(".shop-cart__remove")) { c.splice(+row.dataset.i, 1); save(c); }
		});
		const form = cart.querySelector("[data-cart-form]");
		const msel = form?.querySelector("[name=messenger]"), mbox = form?.querySelector("[data-messenger-contact]");
		msel?.addEventListener("change", () => { mbox.hidden = !msel.value; });
		form?.addEventListener("submit", async (e) => {
			e.preventDefault();
			const L = cart.dataset, st = cart.querySelector("[data-cart-status]"), btn = form.querySelector("[type=submit]");
			const fd = new FormData(form), c = load();
			if (fd.get("website") || !c.length) return;
			if (!L.api) { st.textContent = L.error; return; }
			btn.disabled = true;
			st.textContent = "…";
			const phone = String(fd.get("phone") || "").trim();
			if (phone.replace(/\D/g, "").length < 10) { st.textContent = L.phoneError || "Вкажіть телефон (мінімум 10 цифр)."; btn.disabled = false; return; }
			const email = String(fd.get("email") || "").trim(), messenger = String(fd.get("messenger") || "").trim(), mc = String(fd.get("messengerContact") || "").trim();
			const payload = { name: fd.get("name"), phone };
			if (email) payload.email = email;
			if (messenger) {
				payload.messenger = messenger;
				payload.messengerContact = mc || null;
				payload.notes = "Зв'язок: " + messenger + (mc ? " (" + mc + ")" : "");
			}
			payload.source = location.href;
			payload.items = c.map((x) => ({ crmId: x.crmId || "", quantity: x.qty, fullSlug: "/shop/" + x.slug }));
			try {
				const r = await fetch(L.api, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(payload),
				});
				const j = await r.json().catch(() => ({}));
				if (r.status === 409) { st.textContent = L.priceChanged; return; }
				if (!r.ok) throw new Error(j.error || r.status);
				const ref = j.reference || j.orderNumber || j.number || j.id || "";
				const done = cart.querySelector("[data-cart-done]");
				done.textContent = L.success + (ref ? " " + L.ref + " " + ref : "");
				done.hidden = false;
				form.reset();
				if (mbox) mbox.hidden = true;
				st.textContent = "";
				save([]);
			} catch (err) {
				st.textContent = L.error;
			} finally {
				btn.disabled = false;
			}
		});
	}

	addEventListener("message", (e) => {
		if (e.data && e.data.type === "site:html-block")
			$$("iframe[data-html-block]").forEach((f) => f.contentWindow === e.source && (f.style.height = Math.ceil(e.data.height) + "px"));
	});
	update();
})();
