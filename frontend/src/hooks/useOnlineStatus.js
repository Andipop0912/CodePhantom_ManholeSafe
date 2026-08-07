import { useEffect, useState } from 'react';

// Wraps the browser's online/offline events (navigator.onLine + the two
// window events) behind one hook so every screen that cares about
// connectivity reads from the same source instead of each wiring its own
// listener. navigator.onLine only reflects "has a network interface with a
// route", not "can actually reach the API" — good enough for the UI's
// purpose here (warn before a submit is guaranteed to fail from having no
// link at all), not a substitute for handling a real fetch failure, which
// every API call already does via its own catch block.
export function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);

  useEffect(() => {
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  return isOnline;
}
