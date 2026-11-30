// Lector de XML mínimo para las respuestas SOAP de ARCA (WSAA, padrón y WSFEv1). Son documentos chicos y sin
// atributos relevantes: alcanza con un árbol de elementos sin prefijos de espacio de nombres. No se agrega una
// dependencia para esto. No procesa DTD ni entidades externas (no hay riesgo de XXE).

export type XmlNode = { name: string; text: string; children: XmlNode[] };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? "";
  });
}

export function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

const localName = (qname: string) => qname.slice(qname.indexOf(":") + 1);

/** Arma el árbol. Ante XML mal formado tira un error (el llamador lo trata como falla técnica). */
export function parseXml(xml: string): XmlNode {
  const root: XmlNode = { name: "#root", text: "", children: [] };
  const stack: XmlNode[] = [root];
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.text += m[1];
    else if (m[3]) {
      const name = localName(m[3]);
      if (m[2] === "/") {
        if (stack.length < 2 || top.name !== name) throw new Error(`XML mal formado: cierre inesperado de ${name}`);
        stack.pop();
      } else {
        const node: XmlNode = { name, text: "", children: [] };
        top.children.push(node);
        if (m[5] !== "/") stack.push(node);
      }
    } else if (m[6] !== undefined) top.text += decodeEntities(m[6]);
  }
  if (stack.length !== 1) throw new Error("XML mal formado: elementos sin cerrar");
  return root;
}

/** Primer descendiente con ese nombre (búsqueda en profundidad). */
export function find(node: XmlNode | undefined, name: string): XmlNode | undefined {
  if (!node) return undefined;
  for (const child of node.children) {
    if (child.name === name) return child;
    const deep = find(child, name);
    if (deep) return deep;
  }
  return undefined;
}

/** Hijos directos con ese nombre. */
export function childrenOf(node: XmlNode | undefined, name: string): XmlNode[] {
  return node ? node.children.filter((c) => c.name === name) : [];
}

/** Texto (recortado) del hijo directo con ese nombre, o null si no está o está vacío. */
export function childText(node: XmlNode | undefined, name: string): string | null {
  const child = node?.children.find((c) => c.name === name);
  const text = child?.text.trim();
  return text ? text : null;
}
