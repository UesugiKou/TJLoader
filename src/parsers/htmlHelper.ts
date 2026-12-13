/**
 * 轻量级纯 TypeScript HTML 结构提取工具
 * 兼容浏览器与 Node/vite-node 环境（不依赖 DOMParser 或外部 DOM 库），
 * 专用于解析 1.tongji.edu.cn 服务端渲染表格与表单下拉框。
 */

export interface HtmlSelectOption {
  value: string;
  label: string;
  selected: boolean;
}

export interface HtmlSelectControl {
  id: string;
  name: string;
  options: HtmlSelectOption[];
}

export interface HtmlTableCell {
  text: string;
  rawHtml: string;
  attrs: string;
  isHeader: boolean;
}

export interface HtmlTable {
  attrs: string;
  headers: string[];
  rows: HtmlTableCell[][];
  startIndex: number;
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

export function stripHtmlTags(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n\s+/g, '\n')
    .replace(/\s+\n/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

export function extractAttr(attrs: string, name: string): string {
  const regex = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = attrs.match(regex);
  return (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim();
}

/**
 * 提取 HTML 中所有 <select> 控件及其 <option>
 */
export function extractHtmlSelects(html: string): HtmlSelectControl[] {
  const selects: HtmlSelectControl[] = [];
  const selectRegex = /<select([^>]*)>([\s\S]*?)<\/select>/gi;
  let sMatch: RegExpExecArray | null;

  while ((sMatch = selectRegex.exec(html)) !== null) {
    const attrs = sMatch[1] || '';
    const body = sMatch[2] || '';
    const options: HtmlSelectOption[] = [];
    const optionRegex = /<option([^>]*)>([\s\S]*?)<\/option>/gi;
    let oMatch: RegExpExecArray | null;

    while ((oMatch = optionRegex.exec(body)) !== null) {
      const oAttrs = oMatch[1] || '';
      const label = stripHtmlTags(oMatch[2] || '').replace(/\n/g, ' ').trim();
      const value = extractAttr(oAttrs, 'value') || label;
      const selected = /\bselected\b/i.test(oAttrs);
      if (label || value) {
        options.push({ value, label: label || value, selected });
      }
    }

    selects.push({
      id: extractAttr(attrs, 'id'),
      name: extractAttr(attrs, 'name'),
      options,
    });
  }

  return selects;
}

/**
 * 提取 HTML 中的全部 <table>（支持外层/内层非嵌套表格）
 */
export function extractHtmlTables(html: string): HtmlTable[] {
  const tables: HtmlTable[] = [];
  const tableRegex = /<table([^>]*)>([\s\S]*?)<\/table>/gi;
  let tMatch: RegExpExecArray | null;

  while ((tMatch = tableRegex.exec(html)) !== null) {
    const tableAttrs = tMatch[1] || '';
    const tableBody = tMatch[2] || '';
    const rows: HtmlTableCell[][] = [];

    const trRegex = /<tr([^>]*)>([\s\S]*?)<\/tr>/gi;
    let rMatch: RegExpExecArray | null;

    while ((rMatch = trRegex.exec(tableBody)) !== null) {
      const rowBody = rMatch[2] || '';
      const cells: HtmlTableCell[] = [];
      const cellRegex = /<(th|td)([^>]*)>([\s\S]*?)<\/\1>/gi;
      let cMatch: RegExpExecArray | null;

      while ((cMatch = cellRegex.exec(rowBody)) !== null) {
        const tag = cMatch[1].toLowerCase();
        const cellAttrs = cMatch[2] || '';
        const rawHtml = cMatch[3] || '';
        const text = stripHtmlTags(rawHtml).replace(/\n+/g, ' ').trim();
        cells.push({
          text,
          rawHtml,
          attrs: cellAttrs,
          isHeader: tag === 'th',
        });
      }

      if (cells.length > 0) {
        rows.push(cells);
      }
    }

    let headers: string[] = [];
    if (rows.length > 0) {
      const firstRowIsHeader = rows[0].every((c) => c.isHeader) || /<thead/i.test(tableBody);
      if (firstRowIsHeader) {
        headers = rows[0].map((c) => c.text);
      }
    }

    tables.push({
      attrs: tableAttrs,
      headers,
      rows,
      startIndex: tMatch.index,
    });
  }

  return tables;
}
