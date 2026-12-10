import { type ReactNode, useEffect } from 'react';
import BillingMaintenance from "@/components/BillingMaintenance";
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ErrorBoundary } from '@/components/error-boundary';
import { TooltipProvider } from '@/components/ui/tooltip';
import Home from '@/pages/home';
import HowItWorks from '@/pages/how-it-works';
import Languages from '@/pages/languages';
import Pricing from '@/pages/pricing';
import SignIn from '@/pages/sign-in';
import Translate from '@/pages/translate';
import Library from '@/pages/library';
import Minutes from '@/pages/minutes';
import Watch from '@/pages/watch';
import NotFound from '@/pages/not-found';
import FAQ from '@/pages/faq';
import Privacy from '@/pages/privacy';
import Terms from '@/pages/terms';
import Refunds from '@/pages/refunds';
import PageMetadata from '@/components/PageMetadata';
import CookieNotice from '@/components/CookieNotice';
import { MARKETING_ONLY, APP_URL, isAppPath } from '@/lib/hosting';
import { ClerkProvider } from '@clerk/react';
import { AdminSessionAudit } from '@/components/admin-session-audit';
import { publishableKeyFromHost } from '@clerk/react/internal';
import {
  Route,
  Switch,
  useLocation,
  Router as WouterRouter,
} from 'wouter';

const queryClient = new QueryClient();
const clerkPubKey = MARKETING_ONLY ? undefined : publishableKeyFromHost(window.location.hostname, import.meta.env.VITE_CLERK_PUBLISHABLE_KEY);
const clerkProxyUrl = import.meta.env.VITE_CLERK_PROXY_URL;
const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');
const stripBase = (p: string) => (basePath && p.startsWith(basePath) ? p.slice(basePath.length) || '/' : p);

function WithClerk({ children }: { children: ReactNode }) {
  const [, setLocation] = useLocation();
  if (MARKETING_ONLY) return <>{children}</>;
  return (
    <ClerkProvider
      publishableKey={clerkPubKey}
      proxyUrl={clerkProxyUrl}
      signInUrl={`${basePath}/sign-in`}
      signInFallbackRedirectUrl={`${basePath}/translate`}
      routerPush={(to) => setLocation(stripBase(to))}
      routerReplace={(to) => setLocation(stripBase(to), { replace: true })}
    >
      <AdminSessionAudit />
      {children}
    </ClerkProvider>
  );
}

function Router() {
  const [location] = useLocation();
  if (MARKETING_ONLY && isAppPath(location)) return <AppRedirect />;
  return (
    // Keep a shared shell (sidebar, navbar) outside the boundary so it
    // survives a page crash.
    <RoutedErrorBoundary>
      <Switch>
        <Route path="/" component={Home} />
        <Route path="/how-it-works" component={HowItWorks} />
        <Route path="/languages" component={Languages} />
        <Route path="/pricing" component={Pricing} />
        <Route path="/faq" component={FAQ} />
        <Route path="/privacy" component={Privacy} />
        <Route path="/terms" component={Terms} />
        <Route path="/refunds" component={Refunds} />
        <Route path="/sign-in/*?" component={SignIn} />
        <Route path="/translate" component={Translate} />
        <Route path="/library" component={Library} />
        <Route path="/minutes" component={Minutes} />
        <Route path="/watch/:id" component={Watch} />
        <Route component={NotFound} />
      </Switch>
    </RoutedErrorBoundary>
  );
}

function AppRedirect() {
  useEffect(() => {
    window.location.replace(APP_URL + window.location.pathname + window.location.search + window.location.hash);
  }, []);
  return <main style={{ padding: 40 }}>Opening Any Video Translate…</main>;
}

function RoutedErrorBoundary({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  return <ErrorBoundary resetKey={location}>{children}</ErrorBoundary>;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
          <WithClerk>
            <BillingMaintenance />
            <Router />
            <PageMetadata />
            <CookieNotice />
          </WithClerk>
        </WouterRouter>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
