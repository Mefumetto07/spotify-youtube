# Spotify → YouTube Aktarıcı

Spotify çalma listeni okuyup her şarkıyı YouTube'da arar ve YouTube hesabında yeni bir listeye ekler.
Sunucu yok; site tamamen tarayıcıda çalışır. Telefonda da açılır.

Dosyalar: `index.html`, `app.js`, `core.js`, `config.js`, `style.css` (hepsi aynı klasörde olmalı).

Site ilk açılışta kurulum ekranını gösterir ve aşağıdaki 2. ve 3. adımları linkler ve Kopyala butonlarıyla tek tek anlatır. İki anahtarı `config.js` dosyasına yazarsan kurulum ekranı hiç çıkmaz.

## Bilmen gerekenler

- **Spotify Premium gerekir.** Spotify, kendi yaptığın (Personal) uygulamalar için uygulama sahibinin Premium olmasını istiyor. Sahibi dahil en fazla 6 kişi kullanabilir.
- **Spotify sadece senin oluşturduğun listelerin şarkılarını veriyor.** Başkasının listesini aktarmak için önce Spotify'da kendi listene kopyala.
- **Günde yaklaşık 100 şarkı.** YouTube ücretsiz kotası günde 100 arama izin veriyor. Daha uzun listede site kaldığın yeri kaydeder; ertesi gün "Kaldığın yerden devam et"e basarsın. Kota Türkiye saatiyle 11:00'de (yaz saatinde 10:00) sıfırlanır.
- **Premium yoksa:** Siteyi Spotify girişi olmadan da kullanabilirsin. Şarkıları "Sanatçı - Şarkı" şeklinde yapıştır ya da Exportify gibi bir araçtan aldığın CSV dosyasını yükle.
- Eşleşme otomatik. Emin olamadığı şarkıları "Bulunamayanlar" listesinde gösterir; oraya YouTube linki yapıştırıp elle ekleyebilirsin.

## Kurulum

### 1. Siteyi GitHub Pages'te yayınla (ücretsiz)

Dosyalar zaten `github.com/Mefumetto07/spotify-youtube` reposunda. Repo şimdilik gizli; ücretsiz GitHub'da Pages için herkese açık olması gerekiyor.

1. Repoda **Settings → General**, en altta **Danger Zone → Change visibility → Make public**.
2. **Settings → Pages**: *Source* = **Deploy from a branch**, *Branch* = **main**, klasör **/(root)**, **Save**.
3. 1-2 dakika bekle. Siten: `https://mefumetto07.github.io/spotify-youtube/`

### 2. Spotify Client ID al

1. developer.spotify.com/dashboard adresine Spotify hesabınla gir.
2. **Create app**'e bas. Ad ve açıklama yaz (ör. "Listemi YouTube'a aktar").
3. **Redirect URIs** kutusuna sitedeki *Redirect URI*'yi aynen yapıştır (ör. `https://mefumetto07.github.io/spotify-youtube/`) ve **Add**'e bas.
4. "Which API/SDKs" kısmında **Web API**'yi işaretle, şartları okuyup kaydet.
5. Uygulamanın **Settings** sayfasından **Client ID**'yi kopyala.
6. **User Management** sekmesine kendi adını ve Spotify e-postanı ekle.

### 3. Google (YouTube) Client ID al

1. console.cloud.google.com adresine gir, üstten **yeni proje** oluştur (ör. "spotify-youtube").
2. **APIs & Services → Library**'de **YouTube Data API v3**'ü bul, **Enable**'a bas.
3. **Google Auth Platform** (OAuth consent screen) → **Get started**: uygulama adı, e-postan, *Audience* = **External**, kaydet.
4. **Audience → Test users**'a kendi Gmail adresini ekle.
5. **Clients → Create client**: tür **Web application**. **Authorized JavaScript origins**'e sitedeki *JavaScript origin*'i yaz (ör. `https://mefumetto07.github.io`, sonunda / olmadan). **Create**.
6. Çıkan **Client ID**'yi kopyala.

### 4. Kullan

1. Siteyi aç, iki anahtarı yapıştırıp **Kaydet ve başla**'ya bas (sadece ilk sefer).
2. **Spotify ile giriş yap**, listeni seç.
3. **YouTube'a aktar**'a bas. Google girişi açılır; "Google bu uygulamayı doğrulamadı" uyarısı çıkarsa normal, **Gelişmiş → devam et** de.

Telefonda siteyi açıp tarayıcı menüsünden **Ana ekrana ekle** dersen uygulama gibi açılır.
