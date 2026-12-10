import type { Request } from "express";
import { parsePublishableKey, publishableKeyFromHost } from "@clerk/shared/keys";
import { CLERK_PROXY_PATH, getClerkProxyHost } from "../middlewares/clerkProxyMiddleware";

export function renderAdminPage(page: string, req: Request) {
  const proxyHost = process.env.CLERK_PUBLISHABLE_KEY?.startsWith("pk_live_") ? getClerkProxyHost(req) : undefined;
  const key = publishableKeyFromHost(proxyHost ?? "",process.env.CLERK_PUBLISHABLE_KEY);
  const frontend = parsePublishableKey(key)?.frontendApi;
  if (!frontend) throw new Error("Administrator sign-in is unavailable.");
  const config = JSON.stringify({
    publishableKey:key,
    scriptUrl:proxyHost ? `${CLERK_PROXY_PATH}/npm/@clerk/clerk-js@6/dist/clerk.browser.js`
      : `https://${frontend}/npm/@clerk/clerk-js@6/dist/clerk.browser.js`,
    proxyUrl:proxyHost ? CLERK_PROXY_PATH : undefined,
  }).replace(/</g,"\\u003c");
  return page.replace("__AVT_ADMIN_AUTH_CONFIG__",config);
}

export const adminAuthBootstrap = `
const authConfig=__AVT_ADMIN_AUTH_CONFIG__;
const adminAuth=new Promise((resolve,reject)=>{
  const script=document.createElement('script');
  script.src=authConfig.scriptUrl;script.async=true;script.dataset.clerkPublishableKey=authConfig.publishableKey;
  if(authConfig.proxyUrl)script.dataset.clerkProxyUrl=authConfig.proxyUrl;
  script.onload=async()=>{try{await window.Clerk.load(authConfig.proxyUrl?{proxyUrl:authConfig.proxyUrl}:{});resolve(window.Clerk)}catch(e){reject(Error('Admin sign-in could not refresh. Open the website sign-in page and try again.'))}};
  script.onerror=()=>reject(Error('Admin sign-in could not load. Refresh this page to retry.'));
  document.head.append(script);
});`;
