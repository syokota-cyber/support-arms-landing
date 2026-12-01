/**
 * LP → Web見積（/quote/）への入口
 * - どの入口から見積ページへ進んだかを計測（quote_entry_click / entry）
 * - スマホの画面下の帯：特徴セクションを過ぎたら出し、問い合わせ欄が見えたら隠す
 */

document.querySelectorAll('[data-quote-entry]').forEach((link) => {
  link.addEventListener('click', () => {
    if (typeof window.gtag === 'function') {
      window.gtag('event', 'quote_entry_click', { entry: link.dataset.quoteEntry });
    }
  });
});

const bar = document.getElementById('quoteBar');
const start = document.getElementById('features');
const contact = document.getElementById('contact');

if (bar && start && contact && 'IntersectionObserver' in window) {
  let passedStart = false;
  let contactVisible = false;

  const update = () => {
    const show = passedStart && !contactVisible;
    bar.classList.toggle('is-visible', show);
    bar.setAttribute('aria-hidden', String(!show));
    bar.querySelectorAll('a').forEach((a) => { a.tabIndex = show ? 0 : -1; });
  };

  // 特徴セクションの上端が画面上部を越えたら「通過した」とみなす
  // （セクションが画面より長く IntersectionObserver では境目を拾えないため、スクロールで判定）
  let ticking = false;
  const onScroll = () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      const passed = start.getBoundingClientRect().top < 0;
      if (passed !== passedStart) { passedStart = passed; update(); }
    });
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  new IntersectionObserver(([entry]) => {
    contactVisible = entry.isIntersecting;
    update();
  }).observe(contact);
}
