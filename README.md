# Proffy Backend - Vercel Deployment

Backend server for the Proffy Chrome Extension handling Stripe payments and Firebase data.

## Quick Deploy to Vercel

### 1. Prerequisites
- [Vercel account](https://vercel.com)
- [Stripe account](https://stripe.com)
- [Firebase project](https://console.firebase.google.com)

### 2. Setup Firebase

1. Go to [Firebase Console](https://console.firebase.google.com)
2. Create a new project or select existing
3. Enable **Firestore Database** (Native mode)
4. Go to **Project Settings > Service Accounts**
5. Click **Generate new private key**
6. Save the JSON file - you'll need these values:
   - `project_id` → `FIREBASE_PROJECT_ID`
   - `client_email` → `FIREBASE_CLIENT_EMAIL`
   - `private_key` → `FIREBASE_PRIVATE_KEY`

### 3. Setup Stripe

1. Go to [Stripe Dashboard](https://dashboard.stripe.com)
2. Get your **Secret Key** from Developers > API Keys
3. Create Products:
   - **Pro Plan**: $29/month subscription
   - **Premium Plan**: $79/month subscription
4. Copy the Price IDs (starts with `price_`)

### 4. Deploy to Vercel

#### Option A: One-Click Deploy
[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/YOUR_REPO)

#### Option B: CLI Deploy
```bash
# Install Vercel CLI
npm i -g vercel

# Navigate to backend folder
cd backend

# Login and deploy
vercel login
vercel
```

### 5. Configure Environment Variables

In Vercel Dashboard → Your Project → Settings → Environment Variables, add:

| Variable | Value |
|----------|-------|
| `STRIPE_SECRET_KEY` | `sk_test_...` or `sk_live_...` |
| `STRIPE_WEBHOOK_SECRET` | `whsec_...` |
| `STRIPE_PRO_PRICE_ID` | `price_...` |
| `STRIPE_PREMIUM_PRICE_ID` | `price_...` |
| `FIREBASE_PROJECT_ID` | Your Firebase project ID |
| `FIREBASE_CLIENT_EMAIL` | Firebase service account email |
| `FIREBASE_PRIVATE_KEY` | Firebase private key (include `-----BEGIN...`) |
| `SUCCESS_URL` | `https://your-app.vercel.app/api/payment-success` |
| `CANCEL_URL` | `chrome-extension://your-extension-id/popup.html` |

### 6. Setup Stripe Webhook

1. Go to Stripe Dashboard → Developers → Webhooks
2. Add endpoint: `https://your-app.vercel.app/api/webhooks/stripe`
3. Select events to listen:
   - `checkout.session.completed`
   - `customer.subscription.created`
   - `customer.subscription.updated`
   - `customer.subscription.deleted`
   - `customer.subscription.paused`
   - `customer.subscription.resumed`
   - `invoice.payment_succeeded`
   - `invoice.payment_failed`
   - `customer.subscription.trial_will_end`
4. Copy the **Signing secret** → `STRIPE_WEBHOOK_SECRET`

### 7. Update Chrome Extension

In your extension's `js/payment.js`, update:

```javascript
const config = {
  demoMode: false,  // Set to false for production
  serverUrl: 'https://your-app.vercel.app/api',
  // ...
};
```

## API Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api` | GET | Health check |
| `/api/create-checkout-session` | POST | Create Stripe checkout |
| `/api/create-portal-session` | POST | Create customer portal |
| `/api/verify-subscription` | POST | Verify subscription status |
| `/api/payment-success` | GET | Handle successful payment |
| `/api/cancel-subscription` | POST | Cancel subscription |
| `/api/webhooks/stripe` | POST | Stripe webhook handler |

## Testing

### Test with Stripe CLI

```bash
# Install Stripe CLI
# https://stripe.com/docs/stripe-cli

# Login
stripe login

# Forward webhooks to local
stripe listen --forward-to localhost:3000/api/webhooks/stripe

# Trigger test events
stripe trigger checkout.session.completed
stripe trigger invoice.payment_failed
```

### Test Cards
- Success: `4242 4242 4242 4242`
- Decline: `4000 0000 0000 0002`
- Requires Auth: `4000 0025 0000 3155`

## Firestore Structure

```
users/
  {userId}/
    email: string
    createdAt: timestamp
    subscription:
      status: 'none' | 'trialing' | 'active' | 'past_due' | 'cancelled' | 'paused'
      plan: 'pro' | 'premium' | null
      stripeCustomerId: string
      stripeSubscriptionId: string
      currentPeriodEnd: timestamp
      cancelAtPeriodEnd: boolean
    settings:
      maxLiveAccounts: number
      demoMode: boolean

subscription_logs/
  {logId}/
    userId: string
    event: string
    data: object
    timestamp: timestamp
```

## Troubleshooting

### "User not found" error
- Check if Firebase credentials are correct
- Verify the userId is being passed correctly

### Webhook signature failed
- Make sure `STRIPE_WEBHOOK_SECRET` is the signing secret from Stripe Dashboard
- For local testing, use the CLI's webhook secret

### CORS errors
- The `vercel.json` and `lib/cors.js` handle CORS
- Make sure your extension ID is correct in headers if restricting

## Support

For issues, check:
1. Vercel Function Logs (Vercel Dashboard → Your Project → Deployments → Functions)
2. Stripe Dashboard → Developers → Logs
3. Firebase Console → Firestore → Data
