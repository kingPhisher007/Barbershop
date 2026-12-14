// Loads the web fonts without holding up the first paint. A stylesheet link in <head> would block rendering until
// Google answers, which on a slow phone connection can mean a blank screen. System fonts show first; the real ones swap in.
const link = document.createElement('link');
link.rel = 'stylesheet';
link.href = 'https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@600;700&family=Inter:wght@400;500;600&display=swap';
document.head.append(link);
