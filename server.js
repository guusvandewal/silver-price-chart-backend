import express from 'express';
import fetch from 'node-fetch';
import cors from 'cors';
import dotenv from 'dotenv';
import fs from 'fs/promises';
import path from 'path';

dotenv.config();
const apiKey = process.env.VITE_API_KEY;

if (!apiKey) {
    console.error('❌ Error: VITE_API_KEY is not set in the .env file.');
    console.error('Please create a .env file with: VITE_API_KEY=your_api_key_here');
    process.exit(1);
}

const app = express();
const DATA_FILE = path.join(process.cwd(), 'historical-rates.json');

app.use(cors({
    origin: '*',
    methods: ['GET'],
    allowedHeaders: ['Content-Type']
}));

async function loadHistoricalData() {
    try {
        const data = await fs.readFile(DATA_FILE, 'utf-8');
        return JSON.parse(data);
    } catch (err) {
        console.log('📝 No historical data found, starting fresh');
        return [];
    }
}

async function saveHistoricalData(data) {
    await fs.writeFile(DATA_FILE, JSON.stringify(data, null, 2));
}

async function fetchAndStoreRates() {
    try {
        console.log('🔄 Fetching rates from MetalpriceAPI...');

        const url = `https://api.metalpriceapi.com/v1/latest?api_key=${apiKey}&base=USD&currencies=EUR,XAU,XAG`;
        const r = await fetch(url);

        const responseText = await r.text();
        console.log('📥 Raw API Response:', responseText.substring(0, 200));

        if (!r.ok) {
            console.error('❌ MetalPriceAPI HTTP error:', r.status, r.statusText);
            console.error('Response body:', responseText);
            return null;
        }

        let data;
        try {
            data = JSON.parse(responseText);
        } catch (parseError) {
            console.error('❌ Failed to parse JSON response:', parseError.message);
            console.error('Response was:', responseText);
            return null;
        }

        console.log('📊 Parsed API Response:', JSON.stringify(data, null, 2));

        // Check for API errors in the response
        if (data.success === false || data.error) {
            console.error('❌ API returned an error:', data.message || data.error);
            return null;
        }

        // Validate response structure
        if (!data) {
            console.error('❌ Empty response from API');
            return null;
        }

        if (!data.rates || typeof data.rates !== 'object') {
            console.error('❌ Invalid API response structure.');
            console.error('Expected "rates" object but got:', typeof data.rates);
            console.error('Full response:', JSON.stringify(data, null, 2));
            console.error('💡 Possible issues:');
            console.error('   - Invalid API key');
            console.error('   - Rate limit exceeded (100 requests/month on free tier)');
            console.error('   - API service issue');
            return null;
        }

        const ts = data.timestamp ? data.timestamp * 1000 : Date.now();
        console.log('⏰ Timestamp:', new Date(ts).toISOString());

        const newRates = Object.entries(data.rates).map(([currency, value]) => ({
            currency,
            value,
            time: ts
        }));

        console.log(`✅ Fetched ${newRates.length} rates:`, newRates.map(r => `${r.currency}=${r.value}`).join(', '));

        // Load existing data
        const historical = await loadHistoricalData();
        const timeMap = new Map();

        historical.forEach(r => {
            const key = `${r.time}-${r.currency}`;
            timeMap.set(key, r);
        });

        // Add new rates
        newRates.forEach(r => {
            const key = `${r.time}-${r.currency}`;
            timeMap.set(key, r);
        });

        const merged = Array.from(timeMap.values()).sort((a, b) => a.time - b.time);
        const lastTime = historical.length > 0 ? Math.max(...historical.map(r => r.time)) : 0;
        const useCurrentTime = ts <= lastTime;

        if (useCurrentTime) {
            const currentTime = Date.now();
            console.log(`⚠️  API timestamp hasn't changed. Using current time: ${new Date(currentTime).toISOString()}`);
            newRates.forEach(r => r.time = currentTime);
            newRates.forEach(r => {
                const key = `${r.time}-${r.currency}`;
                timeMap.set(key, r);
            });
        }

        const updated = Array.from(timeMap.values()).sort((a, b) => a.time - b.time);

        if (updated.length > historical.length) {
            const thirtyDaysAgo = Date.now() - (30 * 24 * 60 * 60 * 1000);
            const filtered = updated.filter(r => r.time > thirtyDaysAgo);
            await saveHistoricalData(filtered);
            console.log(`💾 Stored ${filtered.length} data points (last 30 days)`);
        } else {
            console.log('ℹ️  No new data to store');
        }

        return newRates;
    } catch (err) {
        console.error('❌ Error fetching rates:', err.message);
        console.error('Stack:', err.stack);
        return null;
    }
}

// Endpoint: Get latest rates
app.get('/metal-json', async (req, res) => {
    console.log('>>> /metal-json hit from', req.ip);
    const rates = await fetchAndStoreRates();

    if (!rates) {
        return res.status(500).json({ error: 'Failed to fetch rates from API' });
    }

    res.json(rates);
});

// Endpoint: Get historical data
app.get('/metal-json/history', async (req, res) => {
    console.log('>>> /metal-json/history hit from', req.ip);

    try {
        const historical = await loadHistoricalData();
        const { from, to } = req.query;
        let filtered = historical;

        if (from) {
            filtered = filtered.filter(r => r.time >= parseInt(from));
        }
        if (to) {
            filtered = filtered.filter(r => r.time <= parseInt(to));
        }

        console.log(`📤 Returning ${filtered.length} historical records`);
        res.json(filtered);
    } catch (err) {
        console.error('❌ Error loading historical data:', err);
        res.status(500).json({ error: 'Failed to load historical data' });
    }
});

// Endpoint: Get historical data for specific currency
app.get('/metal-json/history/:currency', async (req, res) => {
    const { currency } = req.params;
    console.log(`>>> /metal-json/history/${currency} hit from`, req.ip);

    try {
        const historical = await loadHistoricalData();
        const filtered = historical.filter(r => r.currency === currency.toUpperCase());
        console.log(`📤 Returning ${filtered.length} records for ${currency}`);
        res.json(filtered);
    } catch (err) {
        console.error('❌ Error loading historical data:', err);
        res.status(500).json({ error: 'Failed to load historical data' });
    }
});

// Health check endpoint
app.get('/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Test API endpoint - manually trigger fetch
app.get('/test-api', async (req, res) => {
    console.log('>>> /test-api - Manual API test');
    const rates = await fetchAndStoreRates();
    if (rates) {
        res.json({ success: true, rates });
    } else {
        res.status(500).json({ success: false, error: 'Check server logs for details' });
    }
});

// Start periodic data collection (every 5 minutes)
const INTERVAL = 5 * 60 * 1000;
setInterval(fetchAndStoreRates, INTERVAL);

// Fetch initial data on startup
console.log('🚀 Starting server...');
fetchAndStoreRates();

app.listen(3002, '0.0.0.0', () => {
    console.log('');
    console.log('✅ Server running on port 3002');
    console.log(`⏱️  Collecting data every ${INTERVAL / 1000 / 60} minutes`);
    console.log('');
    console.log('📡 Endpoints:');
    console.log('   GET /metal-json                    - Latest rates');
    console.log('   GET /metal-json/history            - All historical data');
    console.log('   GET /metal-json/history/:currency  - Currency-specific history');
    console.log('   GET /health                        - Health check');
    console.log('   GET /test-api                      - Manual API test');
    console.log('');
    console.log('🔑 Using API key:', apiKey.substring(0, 8) + '...');
    console.log('');
});