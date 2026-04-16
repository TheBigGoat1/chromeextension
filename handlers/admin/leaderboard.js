/**
 * GET /api/admin/leaderboard
 * Aggregate trade performance across all users to build a leaderboard.
 * Scans users → syncs → history to compute:
 *   - Total PnL (from income records)
 *   - Win rate (from trade records)
 *   - Trade count
 *   - Best single trade
 * Query params:
 *   ?limit=N         (default: 50)
 *   ?period=7d|30d|all (default: all)
 */
const corsMiddleware = require('../../lib/cors');
const { authMiddleware, adminMiddleware } = require('../../lib/auth');
const { db } = require('../../lib/firebase');

async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const limit = Math.min(parseInt(req.query?.limit) || 50, 200);
  const period = req.query?.period || 'all';

  try {
    // Get all users
    const usersSnap = await db.collection('users').get();
    const traders = [];

    for (const userDoc of usersSnap.docs) {
      const uid = userDoc.id;
      const userData = userDoc.data();

      // Get profiles
      const profilesSnap = await db.collection('users').doc(uid).collection('profiles').get();
      const profileNames = {};
      profilesSnap.docs.forEach(p => {
        const d = p.data();
        profileNames[p.id] = d.name || 'Unnamed';
      });

      // Get syncs for trade counts
      const syncsSnap = await db.collection('users').doc(uid).collection('syncs').get();
      let totalTradeCount = 0;
      let totalIncomeCount = 0;
      let totalOrdersCount = 0;
      const profilesSynced = new Set();

      syncsSnap.docs.forEach(doc => {
        const d = doc.data();
        totalTradeCount += d.tradesCount || 0;
        totalIncomeCount += d.incomeCount || 0;
        totalOrdersCount += d.ordersCount || 0;
        if (d.profileId) profilesSynced.add(d.profileId);
      });

      // Get history/income docs to compute PnL
      const historySnap = await db.collection('users').doc(uid).collection('history').get();

      let totalPnl = 0;
      let winCount = 0;
      let lossCount = 0;
      let tradeRecordCount = 0;
      let bestTradePnl = 0;
      let bestTradeSymbol = '';
      let totalVolume = 0;
      const tradedSymbols = new Set();

      // Period filter
      let periodStart = 0;
      if (period === '7d') periodStart = Date.now() - 7 * 24 * 60 * 60 * 1000;
      else if (period === '30d') periodStart = Date.now() - 30 * 24 * 60 * 60 * 1000;

      historySnap.docs.forEach(doc => {
        const d = doc.data();

        // Check period
        if (periodStart > 0) {
          const ts = d.updatedAt?.toMillis ? d.updatedAt.toMillis() :
                     d.createdAt?.toMillis ? d.createdAt.toMillis() : 0;
          if (ts < periodStart) return;
        }

        if (d.type === 'income' && Array.isArray(d.records)) {
          d.records.forEach(r => {
            const income = parseFloat(r.income || r.amount || 0);
            if (!isNaN(income)) {
              totalPnl += income;
              if (income > 0) winCount++;
              else if (income < 0) lossCount++;
              if (income > bestTradePnl) {
                bestTradePnl = income;
                bestTradeSymbol = r.symbol || '';
              }
            }
            if (r.symbol) tradedSymbols.add(r.symbol);
          });
        }

        if (d.type === 'binance_trades' && Array.isArray(d.records)) {
          d.records.forEach(r => {
            tradeRecordCount++;
            const qty = parseFloat(r.qty || r.quantity || 0);
            const price = parseFloat(r.price || 0);
            if (!isNaN(qty) && !isNaN(price)) {
              totalVolume += qty * price;
            }
            const pnl = parseFloat(r.realizedPnl || r.pnl || 0);
            if (!isNaN(pnl) && pnl !== 0) {
              totalPnl += pnl;
              if (pnl > 0) winCount++;
              else lossCount++;
              if (pnl > bestTradePnl) {
                bestTradePnl = pnl;
                bestTradeSymbol = r.symbol || '';
              }
            }
            if (r.symbol) tradedSymbols.add(r.symbol);
          });
        }
      });

      // Also check manual trades
      const tradesSnap = await db.collection('users').doc(uid).collection('trades').get();
      tradesSnap.docs.forEach(doc => {
        const d = doc.data();
        if (periodStart > 0) {
          const ts = d.createdAt?.toMillis ? d.createdAt.toMillis() : 0;
          if (ts < periodStart) return;
        }
        tradeRecordCount++;
        const pnl = parseFloat(d.pnl || 0);
        if (!isNaN(pnl) && pnl !== 0) {
          totalPnl += pnl;
          if (pnl > 0) winCount++;
          else lossCount++;
          if (pnl > bestTradePnl) {
            bestTradePnl = pnl;
            bestTradeSymbol = d.symbol || '';
          }
        }
        if (d.symbol) tradedSymbols.add(d.symbol);
      });

      // Only include users with any trading data
      if (tradeRecordCount === 0 && totalIncomeCount === 0 && totalTradeCount === 0) continue;

      const totalDecisions = winCount + lossCount;
      const winRate = totalDecisions > 0 ? Math.round((winCount / totalDecisions) * 100) : 0;

      traders.push({
        uid,
        email: userData.email || '',
        displayName: userData.displayName || null,
        plan: (userData.subscription || {}).plan || 'free',
        planStatus: (userData.subscription || {}).status || 'none',
        totalPnl: Math.round(totalPnl * 100) / 100,
        winRate,
        winCount,
        lossCount,
        tradeCount: tradeRecordCount || totalTradeCount,
        totalVolume: Math.round(totalVolume * 100) / 100,
        bestTradePnl: Math.round(bestTradePnl * 100) / 100,
        bestTradeSymbol,
        profileCount: profilesSnap.docs.length,
        symbolsTraded: tradedSymbols.size,
        topSymbols: [...tradedSymbols].slice(0, 5)
      });
    }

    // Sort by total PnL descending
    traders.sort((a, b) => b.totalPnl - a.totalPnl);

    // Add rank
    const ranked = traders.slice(0, limit).map((t, i) => ({ rank: i + 1, ...t }));

    res.status(200).json({
      leaderboard: ranked,
      total: traders.length,
      period,
      generatedAt: new Date().toISOString()
    });
  } catch (err) {
    console.error('Leaderboard error:', err);
    res.status(500).json({ error: err.message });
  }
}

module.exports = (req, res) => corsMiddleware(authMiddleware(adminMiddleware(handler)))(req, res);
