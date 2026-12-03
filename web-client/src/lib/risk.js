import { CLS } from "./classes";

/* Risk score: class weight + size bonus + heat bonus. High >= 4, Medium = 3, Low <= 2. */
export function risk(d) {
  const s = (CLS[d.cls]?.base || 1) + (d.area > 0.25 ? 2 : d.area > 0.1 ? 1 : 0) + (d.temp > 35 ? 1 : 0);
  return { ...d, score: s, risk: s >= 4 ? "High" : s === 3 ? "Medium" : "Low" };
}
