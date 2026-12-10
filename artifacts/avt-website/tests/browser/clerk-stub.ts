// Fixture-only stand-in for @clerk/react. Never used by the app build.
export const useAuth = () => ({ isLoaded: true, isSignedIn: true, userId: "fixture-user", getToken: async () => "fixture-token" });
export const UserButton = () => null;
