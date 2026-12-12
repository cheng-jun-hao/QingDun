// QingDun site interactions
(function () {
  // Active nav link on scroll
  const sections = document.querySelectorAll("section[id], .section[id]");
  const navLinks = document.querySelectorAll(".nav-links a");

  if (sections.length && navLinks.length) {
    const onScroll = () => {
      let current = "";
      sections.forEach((s) => {
        const top = s.offsetTop - 100;
        if (window.scrollY >= top) current = s.id;
      });
      navLinks.forEach((link) => {
        link.classList.toggle(
          "active",
          link.getAttribute("href") === "#" + current
        );
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
  }

  // Fade-in on scroll
  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((e) => {
        if (e.isIntersecting) {
          e.target.style.opacity = "1";
          e.target.style.transform = "translateY(0)";
          io.unobserve(e.target);
        }
      });
    },
    { threshold: 0.12 }
  );

  document
    .querySelectorAll(".feature, .metric, .arch-step, .cta-band, .hero-stats")
    .forEach((el) => {
      el.style.opacity = "0";
      el.style.transform = "translateY(16px)";
      el.style.transition = "opacity 0.6s ease, transform 0.6s ease";
      io.observe(el);
    });

  // API tabs on docs page
  document.querySelectorAll(".api-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      const group = tab.dataset.group;
      document
        .querySelectorAll(`.api-tab[data-group="${group}"]`)
        .forEach((t) => t.classList.remove("active"));
      document
        .querySelectorAll(`.api-tab-content[data-group="${group}"]`)
        .forEach((c) => c.classList.remove("active"));
      tab.classList.add("active");
      document.getElementById(tab.dataset.target).classList.add("active");
    });
  });

  // 移动端导航菜单
  const navToggle = document.querySelector(".nav-toggle");
  const navPanel = document.getElementById("navLinks");

  if (navToggle && navPanel) {
    const setNav = (open) => {
      navPanel.classList.toggle("open", open);
      navToggle.setAttribute("aria-expanded", String(open));
      navToggle.setAttribute("aria-label", open ? "关闭导航菜单" : "打开导航菜单");
    };
    const isOpen = () => navPanel.classList.contains("open");

    navToggle.addEventListener("click", () => setNav(!isOpen()));

    // 点击任一菜单项后收起
    navPanel.addEventListener("click", (e) => {
      if (e.target.closest("a")) setNav(false);
    });

    // Esc 关闭，并把焦点交还按钮
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && isOpen()) {
        setNav(false);
        navToggle.focus();
      }
    });

    // 视口变宽回到桌面布局时复位，避免残留展开状态
    const desktop = window.matchMedia("(min-width: 901px)");
    desktop.addEventListener("change", (e) => {
      if (e.matches) setNav(false);
    });
  }
})();
