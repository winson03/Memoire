'use strict';

const { Favourites, Notifications, Gallery } = require('../lib/queries');
const Settings = require('../lib/settings');

// Gate the app shell — unauthenticated visitors are sent to the login screen.
function ensureAuth(req, res, next) {
  if (req.isAuthenticated && req.isAuthenticated()) return next();
  if (req.accepts(['html', 'json']) === 'html') return res.redirect('/login');
  return res.status(401).json({ error: 'unauthorized' });
}

// Admin-only routes.
function ensureAdmin(req, res, next) {
  if (req.user && req.user.role === 'admin') return next();
  return res.status(403).send('Forbidden');
}

// Expose the current user + their favourite ids to every view.
function locals(req, res, next) {
  res.locals.currentUser = req.user || null;
  res.locals.favIds = req.user ? Favourites.idsForUser(req.user.id) : [];
  res.locals.query = req.query.q || '';
  res.locals.path = req.path;
  res.locals.navCounts = {
    inbox: req.user ? Gallery.inboxCount(req.user.id) : 0,
    subsDue: req.user ? require('../lib/subscriptions').dueSoon(req.user.id).length : 0,
  };
  // Fast preview trades bandwidth and memory for instant previews. Admins turn
  // it on for themselves from /settings — never applies to storytellers, whose
  // phones are the reason the media windowing exists in the first place.
  res.locals.fastPreview = !!(req.user && req.user.role === 'admin' && Settings.getBool('fast_preview'));
  if (req.user) {
    Notifications.ensureBirthday(req.user);
    res.locals.notifications = Notifications.listForUser(req.user.id, 15);
    res.locals.notifUnread = Notifications.unreadCount(req.user.id);
  } else {
    res.locals.notifications = [];
    res.locals.notifUnread = 0;
  }
  next();
}

module.exports = { ensureAuth, ensureAdmin, locals };
