# Anlık Sohbet (İletişim)

Üyelik, kayıt veya e-posta gerektirmeyen; ziyaretçilerin yalnızca bir **takma ad (nick)** yazarak katılabildiği gerçek zamanlı sohbet uygulaması.

## Özellikler

- **Üyeliksiz ve Hızlı Giriş:** Ziyaretçiler yalnızca takma ad girerek sohbete katılır; başka hiçbir bilgi istenmez.
- **Gerçek Zamanlı Mesajlaşma:** WebSocket (`/ws`) üzerinden anlık mesaj iletimi ve çevrimiçi kullanıcı sayısı takibi.
- **Kalıcı Mesaj Geçmişi:** Mesajlar `data/messages.json` dosyasında saklanır ve sunucu yeniden başlatılsa bile geçmiş korunur.
- **Yönetici (Admin) Yetkisi:**
  - Yönetici girişi yapıldığında hem o an gelen mesajlar hem de geçmiş mesajlar tek tek **Sil** butonuyla kaldırılabilir.
  - Mesajlar işaretlenerek toplu silinebilir veya **Tüm Geçmişi Temizle** ile tüm sohbet geçmişi sıfırlanabilir.
  - Yapılan silme işlemleri tüm bağlı tarayıcılara anlık olarak yansır.

## Kurulum ve Çalıştırma

```bash
npm install
npm start
```

Uygulama varsayılan olarak `http://localhost:3000` adresinde çalışır.

## Ortam Değişkenleri

İsteğe bağlı olarak proje kök dizininde `.env` dosyası oluşturabilirsiniz (`.env.example` dosyasını referans alabilirsiniz):

- `PORT`: Sunucu portu (varsayılan: `3000`)
- `ADMIN_PASSWORD`: Yönetici şifresini sunucu ortamında özelleştirmek için kullanılır. Tanımlanmadığında sunucu tarafındaki kriptografik özet (`scrypt`) doğrulaması geçerli olur; şifre kaynak kodda veya istemci tarafında açık metin olarak yer almaz.
