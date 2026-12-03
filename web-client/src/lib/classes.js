/* Detection classes: label, colour (CSS variable) and base risk weight. */
export const CLS = {
  dry_leaf: { label: "Dry leaf", color: "var(--leaf)", base: 2 },
  twig: { label: "Twig", color: "var(--twig)", base: 2 },
  garbage: { label: "Garbage", color: "var(--garbage)", base: 1 },
  mix: { label: "Mixed pile", color: "var(--mix)", base: 3 },
};

export const classLabel = k => CLS[k]?.label || k;
export const classColor = k => CLS[k]?.color || "#777";
