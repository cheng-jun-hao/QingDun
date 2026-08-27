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
})();
