import { useEffect, useState } from 'react';

export function useTypewriter(text, speed = 38, startDelay = 600) {
  const [displayed, setDisplayed] = useState('');
  const [done, setDone] = useState(false);
  useEffect(() => {
    let interval;
    const start = setTimeout(() => {
      let i = 0;
      interval = setInterval(() => {
        if (i < text.length) { i += 1; setDisplayed(text.slice(0, i)); }
        else { setDone(true); clearInterval(interval); }
      }, speed);
    }, startDelay);
    return () => { clearTimeout(start); clearInterval(interval); };
  }, [text, speed, startDelay]);
  return { displayed, done };
}
