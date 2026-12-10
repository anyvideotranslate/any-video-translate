export function redirectSystemPath({ path }: { path: string }) {
  // Shared media arrives through ACTION_SEND. The root screen reads the raw
  // queued native deliveries after the app has been routed to its home path.
  return path.startsWith('/') ? path : '/';
}