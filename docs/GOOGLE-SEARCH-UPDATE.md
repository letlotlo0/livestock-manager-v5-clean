# Google Search branding update

The production domain is https://livestock-manager.co.za. This update uses the existing Livestock Manager logo and the founder credit already visible on the public homepage. It does not assert a registered company or invent external profiles.

## Deploy
- Back up your GitHub project. Extract the ZIP and copy the contents of its inner `livestock-manager-v5-clean-main` folder over your existing project, preserving the `frontend/` and `backend/` directories. Commit and push. Deploy through your existing Render (or existing frontend hosting) workflow; do not change environment variables, PayFast or database settings.
- Verify https://livestock-manager.co.za/favicon.png (96 x 96 image), https://livestock-manager.co.za/favicon.ico, https://livestock-manager.co.za/robots.txt, https://livestock-manager.co.za/sitemap.xml and https://livestock-manager.co.za/assets/social-preview.png load publicly without login.
- In Google Search Console, select the production property, inspect https://livestock-manager.co.za/, run Test live URL, then Request indexing. Under Sitemaps, submit `sitemap.xml`.
- Google chooses whether and when to show a favicon. Recrawling can take days to weeks. An indexing request is not a guarantee.

## Changes and scope
- Homepage head only: dedicated root favicon, canonical URL, social metadata, website/brand/founder/application JSON-LD.
- Restored six missing icon files referenced by existing HTML and manifest; original logo, ICO, and Apple icon preserved.
- robots.txt permits public crawling and excludes API crawling; it is not an access-control mechanism. Sitemap lists five public pages only. Legacy previous-home.html gets noindex to reduce duplication.
- No changes to backend, application scripts, CSS, dashboard/profile, login, billing, data or hosting configuration. No end-to-end production or Google indexing test was performed.

Google guidance: https://developers.google.com/search/docs/appearance/favicon-in-search and https://developers.google.com/search/docs/appearance/site-names
