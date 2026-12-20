# First-Time Visitor Overlay - Test Guide

## Implementation Summary

Three files were modified:

1. **style.css** - Added `.first-visit-overlay` CSS rules (around line 176)
2. **index.html** - Added `<div id="firstVisitOverlay">` after emergency banner (around line 469)
3. **app.js** - Added `showFirstVisitOverlay()` / `dismissFirstVisitOverlay()` functions and call after map init (around line 1130)

## How to Test Locally

### 1. Verify changes are in place
- Check `style.css` has `.first-visit-overlay` rules
- Check `index.html` has the overlay `<div>` after `#emergencyBanner`
- Check `app.js` has `showFirstVisitOverlay()` called after map creation

### 2. Open the app
- Use incognito/private mode for a clean first visit
- The overlay should appear centered at the top of the map

### 3. Test the flow
| Action | Expected |
|--------|----------|
| First visit (incognito) | Overlay appears with button list |
| Click "Got it" | Overlay dismisses |
| Refresh page | Overlay does NOT re-appear |
| Clear localStorage | Overlay re-appears on next visit |

### 3. LocalStorage key
- **Key**: `ogn_first_visit_overlay`
- **Value on dismissal**: `dismissed`
- **Check**: Application > Storage > Local Storage in browser dev tools

### 4. If overlay doesn't appear
- Verify the three modified files have correct content
- Check browser console for errors
- Ensure the map has fully initialized (the call is after `const map = L.map(...)`)

## Files Modified

- `style.css` - overlay styling, positioning, z-index (2000)
- `index.html` - overlay markup with button explanations
- `app.js` - show/hide logic + localStorage persistence