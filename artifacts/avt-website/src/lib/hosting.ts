// Only the standalone Netlify marketing build uses this mode.
export const MARKETING_ONLY = import.meta.env.VITE_MARKETING_ONLY === "true";
export const APP_URL = "https://plum-pastel-objectmodel.replit.app/website";
export const isAppPath = (pathname: string) => /^\/(translate|library|minutes|watch|sign-in|admin)(\/|$)/.test(pathname);
