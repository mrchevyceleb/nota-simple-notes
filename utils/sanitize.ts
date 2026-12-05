import DOMPurify from 'dompurify';

const ALLOWED_TAGS = [
  'b', 'i', 'u', 's', 'del', 'em', 'strong', 'span', 'br', 'p', 'div',
  'ul', 'ol', 'li', 'img', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'blockquote', 'pre', 'code', 'hr', 'sub', 'sup',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
];

const ALLOWED_ATTR = [
  'style', 'class', 'href', 'src', 'alt', 'target', 'rel', 'data-checked',
  'colspan', 'rowspan', 'scope', 'align', 'span', 'start',
];

export const sanitizeHtml = (html: string): string => {
  const clean = DOMPurify.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
  });

  if (typeof document === 'undefined' || (!clean.includes('<table') && !clean.includes('<a') && !clean.includes('nota-table-wrap'))) {
    return clean;
  }

  const template = document.createElement('template');
  template.innerHTML = clean;

  // Guard against absurd colspan/rowspan/span values from raw HTML
  template.content.querySelectorAll('th, td, col, colgroup').forEach(el => {
    for (const attr of ['colspan', 'rowspan', 'span']) {
      const val = el.getAttribute(attr);
      if (val !== null) {
        const n = Number(val);
        if (!Number.isInteger(n) || n < 1 || n > 100) {
          el.removeAttribute(attr);
        }
      }
    }
  });

  // Wrap every top-level <table> in `.nota-table-wrap` so wide tables scroll cleanly on mobile
  const tables = Array.from(template.content.querySelectorAll('table'));
  for (const table of tables) {
    const parent = table.parentElement;
    if (parent && (parent.classList.contains('nota-table-wrap') || parent.closest('table'))) {
      continue;
    }
    const wrapper = document.createElement('div');
    wrapper.className = 'nota-table-wrap';
    table.parentNode?.insertBefore(wrapper, table);
    wrapper.appendChild(table);
  }

  // Prune empty `.nota-table-wrap` shells left behind if a user deleted a table in contentEditable
  template.content.querySelectorAll('.nota-table-wrap').forEach(wrap => {
    if (!wrap.querySelector('table') && !(wrap.textContent || '').trim()) {
      wrap.remove();
    }
  });

  // Ensure every target="_blank" link carries noopener noreferrer
  template.content.querySelectorAll('a[target="_blank"]').forEach(link => {
    const relTokens = new Set(
      (link.getAttribute('rel') || '')
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean)
    );
    relTokens.add('noopener');
    relTokens.add('noreferrer');
    link.setAttribute('rel', Array.from(relTokens).join(' '));
  });

  return template.innerHTML;
};
