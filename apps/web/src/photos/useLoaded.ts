import { useEffect, useState } from 'react';

/** Whether the browser has all of the picture, so that no frame stands empty while it comes. */
export function useLoaded(src: string | undefined): boolean {
  const [loaded, setLoaded] = useState<string | null>(null);
  useEffect(() => {
    if (!src) return;
    const picture = new Image();
    picture.onload = () => setLoaded(src);
    picture.src = src;
    return () => {
      picture.onload = null;
    };
  }, [src]);
  return src !== undefined && loaded === src;
}
