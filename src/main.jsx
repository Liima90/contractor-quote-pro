import React, { Suspense, lazy } from 'react'
import ReactDOM from 'react-dom/client'

// Customers who scan the QR code land on /book/<name>: show only the booking page (no login, no app).
const isBooking = window.location.pathname.startsWith('/book')
const App = lazy(() => import('./App.jsx'))
const BookingPage = lazy(() => import('./BookingPage.jsx'))

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <Suspense fallback={<div style={{ height: '100vh', background: isBooking ? '#FFFFFF' : '#0D1117' }} />}>
      {isBooking ? <BookingPage /> : <App />}
    </Suspense>
  </React.StrictMode>
)

if (!isBooking && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js')
      .then((reg) => console.log('SW registered:', reg.scope))
      .catch((err) => console.log('SW registration failed:', err));
  });
}
