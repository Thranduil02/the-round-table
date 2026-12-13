# The Round Table

A private log of the pubs you've visited, with a map, ratings, notes and photos.
Everything is stored on the user's own phone. There is no server, no accounts and no database.

## Put it online (GitHub Pages, free)

1. Create a new GitHub repository and upload every file in this folder
   (`index.html`, `app.js`, `style.css`, `sw.js`, `manifest.webmanifest` and the four icon PNGs).
2. Settings -> Pages -> Source: "Deploy from a branch" -> `main` / root -> Save.
3. After a minute it's live at `https://<username>.github.io/<repo>/`. Share that link with anyone.

## Installing on a phone

- **iPhone:** open the link in Safari, tap Share, then Add to Home Screen.
- **Android:** open it in Chrome, menu, then Install app.

## Things to know

- **Each person has their own log**, stored in that browser. There is no sync between devices.
- **Save a copy / Load a copy** (bottom of the app) save and load a single file containing the log and photos.
  It's also how someone moves to a new phone, or shares a log.
- Clearing browser data erases a log, so the app nudges people to back up once they have a few pubs.
- **Updating the site:** change the files, then bump `APP_VERSION` (and `BUILD_DATE`) in `version.js`.
  The version shows at the bottom of the app, and installed copies refresh when it changes.

## Map and search

Pubs appear on the map by themselves as you look around (zoomed in to a town). Visited pubs are red with a gold ring; all others are plain gold.

Tiles come from OpenStreetMap, and pub search uses Nominatim and Overpass. All three have fair-use limits,
fine for friends and family but not for thousands of users. If it grows, switch to a tile provider with a free
tier (MapTiler, Stadia Maps) by changing the tile URL near the top of the map section in `app.js`,
and consider a geocoding service for search.

## Privacy

Nothing is sent to you. Map, search and Near me requests go to OpenStreetMap's servers, which is explained
in the app's About panel.
