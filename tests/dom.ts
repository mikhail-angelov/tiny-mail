import assert from "node:assert/strict";

export function element<K extends keyof HTMLElementTagNameMap = keyof HTMLElementTagNameMap>(selector:string,tag?:K) {
  const node=document.querySelector<HTMLElementTagNameMap[K]>(selector);
  assert.ok(node,"Missing element "+selector);
  if (tag) assert.equal(node.localName,tag,selector);
  return node;
}
