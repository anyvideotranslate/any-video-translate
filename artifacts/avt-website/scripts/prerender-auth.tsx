// Build-time anonymous header only. Never render a real account/session into public HTML.
export const useAuth = () => ({ isSignedIn: false, isLoaded: false });
export const UserButton = () => null;
