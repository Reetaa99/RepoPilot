const component = String.raw`(?:[A-Za-z]*Collider(?:2D)?|Rigidbody(?:2D)?)`;
const object = String.raw`([A-Za-z][\w-]*(?: +[A-Za-z][\w-]*){0,3})`;
const ownerBeforeComponent = new RegExp(String.raw`\b${object}(?:['’]s(?: +(?:GameObject|object))?(?: +['’]s)?| +(?:GameObject|object)) +(${component})\b`, "i");
const componentBeforeOwner = new RegExp(String.raw`\b(${component}) +(?:on|of|attached to) +(?:the +)?${object}(?= +(?:GameObject|object|in|is|has|does|within)\b|[?.!,]|$)`, "i");

export function unityComponentTarget(query: string) {
  const before = ownerBeforeComponent.exec(query);
  const after = before ? null : componentBeforeOwner.exec(query);
  const name = (before?.[1] ?? after?.[2])
    ?.replace(/^.*\b(?:on|for|of|to) +/i, "")
    .replace(/^(?:(?:what|is|does|the|a|an) +)+/i, "").replace(/ +(?:GameObject|object)$/i, "");
  const type = before?.[2] ?? after?.[1];
  return name && type ? { name, type } : null;
}

export function unityPrefabTarget(query: string) {
  return /\b(?!the\b|a\b|an\b)([A-Za-z][\w-]*) +prefab\b/i.exec(query)?.[1] ?? null;
}