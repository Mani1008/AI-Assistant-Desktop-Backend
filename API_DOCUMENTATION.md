# Cheating Daddy Backend API Documentation

## Overview
This backend powers the Cheating Daddy desktop app, handling authentication, subscriptions, usage tracking, and Gemini AI proxying. It is designed for security, scalability, and easy maintenance.

---

## Environment Setup

Create a `.env` file in the backend directory with the following keys:

```
NODE_ENV=production                # 'development' or 'production'
PORT=5000                          # Backend server port
CLIENT_URL=https://your-frontend-url.com  # Allowed frontend domain for CORS
COOKIE_DOMAIN=your-frontend-url.com       # Domain for secure cookies
SESSION_SECRET=your-session-secret        # Random string for session encryption
JWT_SECRET=your-jwt-secret                # Random string for JWT signing
MONGO_URI=mongodb://username:password@host:port/database  # MongoDB connection string
MONGO_USER=username                 # MongoDB username
MONGO_PASSWORD=password             # MongoDB password
GEMINI_API_KEY=your-gemini-api-key  # Gemini API key
STRIPE_SECRET_KEY=your-stripe-secret-key  # Stripe API key for payments
GOOGLE_CLIENT_ID=your-google-client-id    # Google OAuth client ID
GOOGLE_CLIENT_SECRET=your-google-client-secret # Google OAuth client secret
```

**Tips:**
- Never commit `.env` to version control.
- Use strong, random secrets for SESSION_SECRET and JWT_SECRET.
- For local development, set NODE_ENV=development and use localhost URLs.

---

## REST Endpoints

### Authentication
- `GET /auth/google` — Initiates Google OAuth login. Redirects user to Google.
- `GET /auth/google/callback` — Handles OAuth callback. Issues JWT and redirects to desktop app.

### Subscription
- `GET /api/subscription` — Returns current user's subscription status and plan details.
- `POST /api/subscribe` — Starts a Stripe payment flow (requires Stripe integration).

### Usage
- `GET /api/usage` — Returns current usage stats for the authenticated user.

**Example Usage Response:**
```json
{
  "current": 42,
  "total": 1234,
  "lastReset": "2025-08-01T00:00:00.000Z"
}
```

---

## WebSocket API

- **Endpoint:** `ws://<backend-host>:<port>`
- **Authentication:** Pass JWT as a query parameter (`?token=...`) or via `sec-websocket-protocol` header.
- **Flow:**
  1. Connect and authenticate (invalid JWT = immediate disconnect)
  2. Send message (Gemini prompt as plain text)
  3. Receive Gemini API response as JSON
  4. Receive notifications when usage approaches (80%) or exceeds (100%) limits

**Example Notification:**
```json
{
  "notification": "You are approaching your usage limit.",
  "usage": 80,
  "usageLimit": 100,
  "percent": 80
}
```

**Example Error:**
```json
{
  "error": "Access denied",
  "details": "Usage limit exceeded for your subscription tier."
}
```

---

## Usage Tracking & Enforcement
- Usage is tracked per user and per billing period (monthly reset)
- Subscription plans define usage limits (e.g., Free: 100 calls/month, Pro: 1000 calls/month)
- Users are notified at 80% and blocked at 100%
- Usage is incremented after each successful Gemini API call

**Troubleshooting:**
- If usage is not updating, check MongoDB connection and user schema.
- If notifications are missing, verify WebSocket client handles JSON messages.

---

## Security Features
- Rate limiting (prevents abuse)
- CSRF protection (prevents cross-site attacks)
- Input sanitization (prevents NoSQL injection)
- Secure session and JWT handling
- CORS restricted to trusted domains
- Logging with Winston (see `logs/` folder)

**Tips:**
- Always use HTTPS in production.
- Rotate secrets periodically.
- Monitor logs for suspicious activity.

---

## Maintenance & Admin
- Usage can be reset monthly via cron or admin endpoint (see UserSchema.statics.resetMonthlyUsage)
- Admins can manage users and plans via database or future endpoints
- To add new plans, update the SubscriptionPlan collection

---

## Testing
- Test OAuth flow using Google test accounts
- Test subscription logic with Stripe test keys
- Test WebSocket proxy using `wscat`, Postman, or a Node.js script
- Simulate high usage to verify notifications and enforcement

---

## Deployment
- Recommended: Render, Railway, Heroku, AWS, etc.
- Use HTTPS in production (TLS/SSL)
- Set up CI/CD for automated deployments
- Monitor logs and resource usage
- Set environment variables securely in your cloud provider

---

## Common Issues & Solutions
- **MongoDB connection error:** Check MONGO_URI format and credentials
- **Authentication failed:** Verify JWT_SECRET and token generation
- **Stripe errors:** Ensure STRIPE_SECRET_KEY is valid and Stripe is configured
- **Gemini API errors:** Check GEMINI_API_KEY and API limits

---

## Contact & Support
For issues or contributions, contact the project maintainer or open a GitHub issue.

---

## Change Log
- 2025-08-28: Added usage notifications, improved documentation
- 2025-08-27: Implemented WebSocket Gemini proxy, subscription enforcement
- 2025-08-26: Initial backend setup
