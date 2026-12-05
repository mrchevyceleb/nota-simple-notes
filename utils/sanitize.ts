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

const MEANINGFUL_CHILD_SELECTOR = 'img, hr, pre, blockquote, ul, ol, h1, h2, h3, h4, h5, h6, a, audio, video';

export const sanitizeHtml = (html: string): string => {
  const clean = DOMPurify.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
  });

  if (
    typeof document === 'undefined' ||
    (!clean.includes('<table') && !clean.includes('<a') && !clean.includes('<img') && !clean.includes('<ol') && !clean.includes('nota-table-wrap') && !clean.includes('checklist-item') && !clean.includes('nota-checklist'))
  ) {
    return clean;
  }

  const template = document.createElement('template');
  template.innerHTML = clean;

  // Match API attribute rules strictly across both sanitizers (`colspan`, `rowspan`, `span`, `start`)
  template.content.querySelectorAll('th, td, col, colgroup').forEach(el => {
    for (const attr of ['colspan', 'rowspan', 'span']) {
      const raw = el.getAttribute(attr);
      if (raw !== null) {
        const val = raw.trim();
        if (!/^[1-9]\d{0,2}$/.test(val) || Number(val) > 100) {
          el.removeAttribute(attr);
        } else {
          el.setAttribute(attr, val);
        }
      }
    }
  });

  template.content.querySelectorAll('ol[start]').forEach(ol => {
    const val = (ol.getAttribute('start') || '').trim();
    if (!/^-?\d{1,9}$/.test(val)) {
      ol.removeAttribute('start');
    } else {
      ol.setAttribute('start', val);
    }
  });

  // Drop empty <img> tags whose src was stripped
  template.content.querySelectorAll('img').forEach(img => {
    if (!(img.getAttribute('src') || '').trim()) {
      img.remove();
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

  // Handle orphaned `.nota-table-wrap` divs with no <table>: preserve meaningful children (e.g. images) by unwrapping, remove only truly empty shells
  template.content.querySelectorAll('.nota-table-wrap').forEach(wrap => {
    if (wrap.querySelector('table')) return;
    const hasMeaningfulContent =
      Boolean(wrap.querySelector(MEANINGFUL_CHILD_SELECTOR)) ||
      (wrap.textContent || '').trim().length > 0;
    if (hasMeaningfulContent) {
      wrap.replaceWith(...Array.from(wrap.childNodes));
    } else {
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

  // Expose valid ARIA checkbox semantics on markdown checklists without accepting untrusted raw `role` attrs
  template.content.querySelectorAll('ul.nota-checklist').forEach(ul => {
    ul.setAttribute('role', 'group');
    ul.setAttribute('aria-label', 'Checklist');
  });
  template.content.querySelectorAll('.checklist-item').forEach(item => {
    const checked = item.getAttribute('data-checked') === 'true';
    item.setAttribute('role', 'checkbox');
    item.setAttribute('aria-checked', checked ? 'true' : 'false');
  });

  return template.innerHTML;
};
