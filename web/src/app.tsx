// The app shell.

import { useEffect, useState } from 'react';
import { api } from './lib/api';
import { app, siteProvidesNavigation, type Identity } from './lib/htcondor';

export function App() {
  const [me, setMe] = useState<Identity | null>(null);

  useEffect(() => {
    api.me().then(setMe).catch(() => setMe({ authenticated: false }));
  }, []);

  return (
    <main>
      <h1>{app.name}</h1>
      <p className="lede">
        {me?.authenticated ? `Signed in as ${me.username}.` : 'Loading…'}
        {!siteProvidesNavigation() && (
          <>
            {' '}
            <a href="/" data-testid="back-to-console">
              Back to the HTCondor console
            </a>
          </>
        )}
      </p>
    </main>
  );
}
