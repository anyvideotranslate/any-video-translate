type L = (m: string) => void;
const ls = new Set<L>();
export function notify(m: string) {
  ls.forEach((l) => l(m));
}
export function subscribe(l: L) {
  ls.add(l);
  return () => {
    ls.delete(l);
  };
}
