// Homepage behaviour: highlight the nav link for the section in view, and keep the
// footer year current. The blog cards are plain HTML in index.html now.
(() => {
    const links = new Map(
        [...document.querySelectorAll('.nav-links a[href^="#"]')]
            .map((a) => [a.getAttribute('href').slice(1), a])
    );

    if ('IntersectionObserver' in window && links.size) {
        const navHeight = document.querySelector('.site-nav')?.offsetHeight || 0;
        const visible = new Map();
        const observer = new IntersectionObserver((entries) => {
            entries.forEach((entry) => {
                visible.set(entry.target.id, entry.isIntersecting ? entry.intersectionRect.height : 0);
            });
            let current = null;
            let best = 0;
            visible.forEach((height, id) => {
                if (height > best) { best = height; current = id; }
            });
            links.forEach((link, id) => {
                if (id === current) link.setAttribute('aria-current', 'true');
                else link.removeAttribute('aria-current');
            });
        }, {
            // Only the upper part of the viewport, below the sticky nav, counts as "in view".
            rootMargin: `-${navHeight}px 0px -45% 0px`,
            threshold: [0, 0.1, 0.25, 0.5, 0.75, 1],
        });
        links.forEach((_, id) => {
            const section = document.getElementById(id);
            if (section) observer.observe(section);
        });
    }

    const year = document.getElementById('year');
    if (year) year.textContent = String(new Date().getFullYear());
})();
