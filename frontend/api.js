(function () {
  const TOKEN_KEY = 'dp_token';
  const USER_KEY = 'dp_user';

  function getBaseUrl() {
    return (window.DOPAMINE_PULSE_CONFIG && window.DOPAMINE_PULSE_CONFIG.API_BASE_URL) || 'http://localhost:4000';
  }

  function getToken() {
    return window.localStorage.getItem(TOKEN_KEY);
  }

  function setSession(token, user) {
    if (token) window.localStorage.setItem(TOKEN_KEY, token);
    if (user) window.localStorage.setItem(USER_KEY, JSON.stringify(user));
  }

  function clearSession() {
    window.localStorage.removeItem(TOKEN_KEY);
    window.localStorage.removeItem(USER_KEY);
  }

  function getCachedUser() {
    try {
      const raw = window.localStorage.getItem(USER_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function getLocalDateStr(date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function shiftDateStr(dateStr, deltaDays) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d + deltaDays);
    return getLocalDateStr(dt);
  }

  async function request(path, options = {}) {
    const headers = new Headers(options.headers || {});
    if (options.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const token = getToken();
    if (token && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`);
    }

    let response;
    try {
      response = await fetch(`${getBaseUrl()}${path}`, {
        method: options.method || 'GET',
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
    } catch {
      const err = new Error(
        `Cannot reach the Dopamine Pulse backend (${getBaseUrl()}). Check that the API server is running.`
      );
      err.code = 'NETWORK_ERROR';
      throw err;
    }

    let data = null;
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      data = await response.json();
    }

    if (!response.ok) {
      if (response.status === 401 && !options.skipAuthRedirect) {
        clearSession();
        if (!window.location.pathname.endsWith('auth.html') && !window.location.pathname.endsWith('/auth')) {
          window.location.replace('./auth.html');
        }
      }
      const message =
        (data && data.error && data.error.message) ||
        `Request failed with status ${response.status}.`;
      const err = new Error(message);
      err.status = response.status;
      err.code = data && data.error && data.error.code;
      throw err;
    }

    return data;
  }

  window.DopaminePulseAPI = {
    getBaseUrl,
    getToken,
    setSession,
    clearSession,
    getCachedUser,
    getLocalDateStr,
    shiftDateStr,
    request,

    async login(email, password) {
      const data = await request('/api/auth/login', {
        method: 'POST',
        body: { email, password },
        skipAuthRedirect: true,
      });
      setSession(data.token, data.user);
      return data;
    },

    async register({ email, password, firstName, timezone }) {
      const data = await request('/api/auth/register', {
        method: 'POST',
        body: { email, password, firstName, timezone },
        skipAuthRedirect: true,
      });
      setSession(data.token, data.user);
      return data;
    },

    async forgotPassword(email) {
      return request('/api/auth/forgot-password', {
        method: 'POST',
        body: { email },
        skipAuthRedirect: true,
      });
    },

    async resetPassword(token, newPassword) {
      return request('/api/auth/reset-password', {
        method: 'POST',
        body: { token, newPassword },
        skipAuthRedirect: true,
      });
    },

    async me() {
      const data = await request('/api/auth/me');
      if (data && data.user) {
        setSession(getToken(), data.user);
      }
      return data;
    },

    async getDayLogs(dateStr) {
      return request(`/api/logs?date=${encodeURIComponent(dateStr)}`);
    },

    async saveHourLog(dateStr, hour24, payload) {
      return request(`/api/logs/${encodeURIComponent(dateStr)}/${encodeURIComponent(String(hour24))}`, {
        method: 'PUT',
        body: payload,
      });
    },

    async deleteHourLog(dateStr, hour24) {
      return request(`/api/logs/${encodeURIComponent(dateStr)}/${encodeURIComponent(String(hour24))}`, {
        method: 'DELETE',
      });
    },

    async updateReminders(payload) {
      return request('/api/reminders', {
        method: 'PUT',
        body: payload,
      });
    },

    async snoozeReminder(minutes = 30) {
      return request('/api/reminders/snooze', {
        method: 'POST',
        body: { minutes },
      });
    },

    async skipHour(dateStr, hour24) {
      return request('/api/reminders/skip', {
        method: 'POST',
        body: { date: dateStr, hour: hour24 },
      });
    },

    async getInsights({ dateStr, rangeDays } = {}) {
      const params = new URLSearchParams();
      if (dateStr) params.set('date', dateStr);
      if (rangeDays) params.set('rangeDays', String(rangeDays));
      const qs = params.toString();
      return request(`/api/insights${qs ? `?${qs}` : ''}`);
    },

    async analyzeInsights({ rangeDays = 1, referenceDate, provider = 'auto', focusQuestion = '' } = {}) {
      return request('/api/insights/analyze', {
        method: 'POST',
        body: { rangeDays, referenceDate, provider, focusQuestion },
      });
    },

    async exportLogs({ range = 'all', dateStr } = {}) {
      const params = new URLSearchParams();
      params.set('range', String(range));
      if (dateStr) params.set('date', dateStr);
      return request(`/api/logs/export?${params.toString()}`);
    },
  };
})();
