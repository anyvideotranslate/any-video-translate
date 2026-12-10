/** Script/font representative for pre-rendered, six-style sample sprites. */
const GROUPS: Record<string, string[]> = {
  hi: ["hi", "mr", "ne", "kok", "mai", "sa", "doi", "brx"],
  ta: ["ta"], kn: ["kn"], bn: ["bn", "as"], te: ["te"], ml: ["ml"],
  gu: ["gu"], pa: ["pa"], or: ["or"], ar: ["ar", "fa", "sd", "ps"],
  ur: ["ur", "ks"], he: ["he", "yi"], am: ["am"], zh: ["zh", "ja", "yue", "ko"],
  si: ["si"], my: ["my"], km: ["km"], lo: ["lo"], th: ["th"], bo: ["bo"],
  sat: ["sat"], mni: ["mni"], hy: ["hy"], ka: ["ka"],
};
export function subtitleSampleKey(language = "en"): string {
  const code = language.toLowerCase().split("-")[0];
  return Object.entries(GROUPS).find(([, codes]) => codes.includes(code))?.[0] ?? "en";
}
