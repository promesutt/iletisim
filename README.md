# Anlık Sohbet (İletişim)

Üyelik, kayıt veya e-posta gerektirmeyen; ziyaretçilerin yalnızca bir **takma ad (nick)** yazarak katılabildiği gerçek zamanlı sohbet uygulaması.

## Özellikler

- **Üyeliksiz ve Hızlı Giriş:** Ziyaretçiler yalnızca takma ad girerek sohbete katılır; başka hiçbir bilgi istenmez.
- **Gerçek Zamanlı Mesajlaşma:** WebSocket (`/ws`) üzerinden anlık mesaj iletimi ve çevrimiçi kullanıcı sayısı takibi.
- **Kalıcı Mesaj Geçmişi:**
  - **Netlify ortamında:** Mesajlar **Netlify Blobs** üzerinde kalıcı olarak saklanır.
  - **Yerel Node.js ortamında:** Mesajlar `data/messages.json` dosyasında saklanır.
- **Yönetici (Admin) Yetkisi:**
  - Yönetici girişi yapıldığında hem o an gelen mesajlar hem de geçmiş mesajlar tek tek **Sil** butonuyla kaldırılabilir.
  - Mesajlar işaretlenerek toplu silinebilir veya **Tüm Geçmişi Temizle** ile tüm sohbet geçmişi sıfırlanabilir.
  - Yapılan silme işlemleri tüm bağlı tarayıcılara anlık olarak yansır.

## Netlify ile Yayınlama (GitHub Üzerinden)

Proje **Netlify Server** ([netlify/server/index.mjs](netlify/server/index.mjs)), **Netlify Blobs** ve [netlify.toml](netlify.toml) ile uyumludur:

1. Bu GitHub reposunu Netlify panelinden **Add new site → Import an existing project** ile bağlayın.
2. Build ayarları `netlify.toml` dosyasından otomatik okunur (`publish = "public"`, `NODE_VERSION = "24"`).
3. İsterseniz Netlify panelinde **Environment variables** kısmından `ADMIN_PASSWORD` değişkenini (**Functions** kapsamıyla) tanımlayarak yönetici şifresini özelleştirebilirsiniz. Tanımlanmazsa sunucu tarafındaki `scrypt` özeti üzerinden doğrulama yapılır.

> Not: Netlify Server şu anda Early Access aşamasındadır ve kredi tabanlı (veya kredisi etkin Enterprise) Netlify planlarında çalışır.

## Yerel Kurulum ve Çalıştırma

```bash
npm install
npm start
```

Uygulama varsayılan olarak `http://localhost:3000` adresinde çalışır.
