"""Tiny Supabase REST client using the service-role key (server side only, never in the browser)."""
import os

import requests


class Supa:
    def __init__(self, url=None, key=None):
        self.url = (url or os.environ["SUPABASE_URL"]).rstrip("/") + "/rest/v1"
        key = key or os.environ["SUPABASE_SERVICE_ROLE_KEY"]
        self.s = requests.Session()
        self.s.headers.update({"apikey": key, "Authorization": f"Bearer {key}", "Content-Type": "application/json"})

    def select(self, table, **params):
        rows, start = [], 0
        while True:
            r = self.s.get(f"{self.url}/{table}", params=params, headers={"Range": f"{start}-{start + 999}"}, timeout=60)
            r.raise_for_status()
            chunk = r.json()
            rows += chunk
            if len(chunk) < 1000:
                return rows
            start += 1000

    def upsert(self, table, rows, on_conflict="id"):
        # PostgREST needs every row in one request to have the same keys, so group rows by key set.
        groups = {}
        for row in rows:
            groups.setdefault(tuple(sorted(row)), []).append(row)
        for batch in groups.values():
            for i in range(0, len(batch), 200):
                r = self.s.post(
                    f"{self.url}/{table}", params={"on_conflict": on_conflict}, json=batch[i:i + 200],
                    headers={"Prefer": "resolution=merge-duplicates,return=minimal"}, timeout=60,
                )
                if not r.ok:
                    print("Upsert failed:", r.status_code, r.text[:500])
                r.raise_for_status()

    def update(self, table, match, values):
        r = self.s.patch(f"{self.url}/{table}", params={k: f"eq.{v}" for k, v in match.items()}, json=values,
                         headers={"Prefer": "return=minimal"}, timeout=60)
        r.raise_for_status()

    def insert(self, table, row):
        r = self.s.post(f"{self.url}/{table}", json=row, headers={"Prefer": "return=representation"}, timeout=60)
        r.raise_for_status()
        return r.json()[0]
