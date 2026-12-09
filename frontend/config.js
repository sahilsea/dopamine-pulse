/**
 * Dopamine Pulse Frontend Configuration
 *
 * Update PRODUCTION_API_URL to your deployed Render Web Service URL
 * (for example: "https://dopamine-pulse-api.onrender.com").
 */
(function () {
  const PRODUCTION_API_URL = 'https://dopamine-pulse-api.onrender.com';
  const LOCAL_API_URL = 'http://localhost:4000';

  const isLocalHost =
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1' ||
    window.location.protocol === 'file:';

  const override = window.localStorage.getItem('dp_api_base_url');
  const baseUrl = (override || (isLocalHost ? LOCAL_API_URL : PRODUCTION_API_URL)).replace(/\/+$/, '');

  window.DOPAMINE_PULSE_CONFIG = {
    API_BASE_URL: baseUrl,
  };
})();
