<div align="center"><a href="README.md">English</a><span> · </span><a href="README.fr.md">Français</a><span> · </span><a href="README.de.md">Deutsch</a><span> · </span><a href="README.es.md">Español</a><span> · </span><a href="README.pt-BR.md">Português (Brasil)</a><span> · </span><a href="README.it.md">Italiano</a><span> · </span><a href="README.ja.md">日本語</a><span> · </span><a href="README.zh-CN.md">简体中文</a><span> · </span><a href="README.ar.md">العربية</a><span> · </span><strong>Türkçe</strong><span> · </span><a href="README.vi.md">Tiếng Việt</a><span> · </span><a href="README.ru.md">Русский</a><span> · </span><a href="README.uk.md">Українська</a></div>
<br />

<p align="center"><a href="https://yogurt.so?utm_source=github&utm_medium=readme&utm_campaign=yogurt"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-banner-app-dark.webp"><img src="docs/assets/readme-banner-app-light.webp" width="880" alt="Yogurt. Görüşmeye bot katılmadan yapay zekâyla toplantı notları. Uygulamada bir lansman planlama toplantısı ve açık olan Sor paneli görünüyor."></picture></a></p>

<div align="center"><strong>Yogurt</strong></div>
<div align="center">Görüşmenize bot katılmadan yapay zekâyla toplantı notları alın. Notlarınız size özel kalsın.<br />Granola, Otter ve Fireflies’a ücretsiz ve açık kaynaklı bir alternatif.</div>
<br />
<div align="center">
<a href="https://yogurt.so?utm_source=github&utm_medium=readme&utm_campaign=yogurt">Web sitesi</a>
<span> · </span>
<a href="https://github.com/FrigadeHQ/yogurt">GitHub</a>
</div>

<div align="center"><sub><i><a href="README.md">İngilizce README</a> dosyasından çevrilmiştir. Bir fark varsa İngilizce sürüm günceldir.</i></sub></div>

## Giriş

Yogurt, mikrofonunuzdan ve görüşmeden gelen sesi kaydeder, ardından konuşmayı Mac, Windows veya Linux bilgisayarınızda yazıya döküp özetler. Zoom, Teams ve Meet’te kimin konuştuğunu adıyla gösterir ve birden fazla toplantıyı kapsayan sorularınızı kaynak göstererek yanıtlar.

## Yogurt’u neden geliştirdik?

Konuştuklarımız bize özel kalmalı. İyi toplantı notları almak için başka bir şirketin sunucularına veya bir hesaba ihtiyaç duymamalıyız. Bu yüzden Yogurt’u görüşmeleri bilgisayarınızda kaydedecek, yazıya dökecek ve özetleyecek şekilde geliştirdik. Modelleri indirmek ve güncellemeleri denetlemek için ve bir notu paylaşmayı seçtiğinizde internete bağlanır.

## Yogurt ile tanışın

https://github.com/user-attachments/assets/0d5ea4bd-7c03-4f00-9da4-a591dcf5c482

## İndir

Yogurt’u [Mac](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-mac-arm64.dmg), [Windows](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-windows-x64-setup.exe) ve [Linux](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-linux-x86_64-setup.AppImage) için ücretsiz indirebilirsiniz.

Mac’te kurulum için [Homebrew](https://brew.sh) da kullanabilirsiniz.

```sh
brew install --cask frigadehq/yogurt/yogurt
```

## Özellikler

- **Canlı döküm.** Yogurt görüşmeleri kaydeder ve siz konuşurken söylenenleri yazıya döker.
- **Toplantı özetleri.** Yogurt, konuşmayı ve eklediğiniz notları birlikte özetler.
- **Varsayılan olarak gizli.** Ses kayıtlarınız ve konuşma dökümleriniz bilgisayarınızda kalır, yapay zekâ da bilgisayarınızda çalışır.
- **Ücretsiz ve açık kaynaklı.** Yogurt’u hesap açmadan kullanabilirsiniz.
- **Kim ne söyledi?** Yogurt, Mac, Windows ve Linux’ta Zoom, Teams ve Meet görüşmelerinde kimin konuştuğunu adıyla gösterir.
- **Dil seçimi.** Tek dilde yapılan toplantılar için 99 dilden birini seçin veya Otomatik seçeneğini kullanın. Otomatik mod her iki tarafı kendi dilinde takip eder ve toplantı sırasında biri başka bir dile geçtiğinde ona ayak uydurur.
- **Kayıt hatırlatmaları.** Desteklenen bir uygulamada görüşme başladığında Yogurt kayıt başlatmayı önerir.
- **Kaynaklı yanıtlar.** Yogurt birden fazla toplantıyı kapsayan soruları yanıtlar ve kaynağa bağlantı verir.
- **Klasörler ve arama.** Toplantıları klasöre, başlığa, notlara veya konuşma dökümüne göre bulabilirsiniz.
- **Kopyalama ve dışa aktarma.** Notları veya konuşma dökümlerini kopyalayabilir ya da her ikisini de Markdown olarak kaydedebilirsiniz.
- **Yerel MCP sunucusu.** Bu özelliği açtığınızda bilgisayarınızdaki uygulamalar notlarınızı, konuşma dökümlerinizi, ses kayıtlarınızı ve her toplantının takvim bilgilerini (katılımcıların adlarını ve e-posta adreslerini) okuyabilir.
- **Kaydı otomatik durdurma.** Yogurt varsayılan olarak görüşmenin bittiğini algıladığında kaydı durdurur. Yeni not ile kendiniz kayıt başlattıysanız, kaydettiğiniz şey bir görüşme olmayabileceği için durdurmadan önce size sorar.

## Demoyu izleyin

https://github.com/user-attachments/assets/da16b894-beb1-491a-89e1-fd10666dc9b8

## Nasıl çalışır?

1. **Kaydedin.** Mikrofonunuzdan ve görüşmeden gelen sesi kaydetmeye başlayın. Kendi notlarınızı da ekleyebilirsiniz.
2. **Yazıya dökün.** Yogurt, whisper.cpp’yi ve desteklenen Mac’lerde Apple SpeechAnalyzer’ı kullanır.
3. **Özetleyin ve soru sorun.** Ağırlıkları açık bir model, llama.cpp aracılığıyla bilgisayarınızda çalışır.

Bir notu paylaşmadığınız sürece toplantı verileri bilgisayarınızda kalır. Yogurt, modelleri indirmek ve güncellemeleri denetlemek için internete bağlanır.

<details><summary>Toplantılarınız, kayıtlarınız, ayarlarınız ve modelleriniz nerede saklanır?</summary>

- Mac’te `~/Library/Application Support/Yogurt` kullanılır.
- Windows’ta `%APPDATA%\Yogurt` kullanılır.
- Linux’ta `~/.config/Yogurt` kullanılır. `XDG_CONFIG_HOME` tanımlıysa `$XDG_CONFIG_HOME/Yogurt` kullanılır.

</details>

## Sık sorulan sorular

<details><summary><strong>Nasıl bir bilgisayar gerekiyor?</strong></summary>

<br>

> Apple silicon çipli ve macOS 14.4 veya üstünü çalıştıran bir Mac, Windows 10 (sürüm 2004) veya üstünü çalıştıran 64 bit bir PC ya da Ubuntu 22.04 veya üstünü çalıştıran 64 bit bir Linux bilgisayar gerekir. Her biri için en az 8 GB bellek gerekir. Bilgisayarınız konuşmayı anında yazıya dökecek kadar hızlı değilse Yogurt her toplantıyı biter bitmez yazıya döker. Windows ve Linux’ta takviminizi özel bir takvim bağlantısıyla bağlayabilirsiniz.

</details>

<details><summary><strong>Yogurt toplantılarıma katılır mı?</strong></summary>

<br>

> Hayır. Yogurt mikrofonunuzdan gelen sesi ve bilgisayarınızda çalınan sesi kaydeder. Görüşmeye bot katılmadığı için diğer katılımcılara kayıt yaptığınızı bildirin.

</details>

<details><summary><strong>Ses kayıtları saklanıyor mu?</strong></summary>

<br>

> Ses kayıtları varsayılan olarak saklanır. Gelecekteki toplantılar için bu seçeneği Ayarlar’dan kapatabilirsiniz.

</details>

<details><summary><strong>Yogurt ücretsiz mi?</strong></summary>

<br>

> Evet. Yogurt ücretsizdir ve MIT lisansıyla açık kaynaklıdır. Hesap gerekmez.

</details>

<details><summary><strong>Yogurt çevrimdışı çalışır mı?</strong></summary>

<br>

> Evet. Yapay zekâ modellerini bir kez indirdikten sonra konuşmalar bilgisayarınızda yazıya dökülür ve özetlenir.

</details>

<details><summary><strong>Yogurt toplantılarımı yapay zekâ eğitiminde kullanıyor mu? Yogurt ekibinden biri toplantılarımı okuyabilir mi?</strong></summary>

<br>

> Hayır. Kayıtlarınız, konuşma dökümleriniz ve notlarınız bilgisayarınızda kalır. Yapay zekâ modelleri de orada çalışır ve toplantılarınızdan öğrenmez. Yogurt ekibinden kimse bunları okuyamaz. Bize ulaşabilecek tek şey, oluşturmayı seçtiğiniz bir paylaşım bağlantısıdır. Bu kopya önce bilgisayarınızda şifrelenir ve anahtar hiçbir zaman sunucumuza ulaşmaz. Yogurt ayrıca modellerini indirmek, güncellemeleri denetlemek, bir takvim bağlantısı eklediyseniz takviminizi okumak ve Granola’yı bağladıysanız Granola notlarınızı almak için internete bağlanır.

</details>

<details><summary><strong>Yogurt gizli toplantılar için güvenli mi?</strong></summary>

<br>

> Yogurt toplantılarınızı bilgisayarınızda tutar. Ses kayıtları hiçbir zaman bir sunucuya yüklenmez. Yazıya dökme ve özetleme çevrimdışı yapılır. Bir toplantı için paylaşım bağlantısı oluşturmadığınız sürece o toplantıdan hiçbir şey bize ulaşmaz. Bu nedenle Yogurt, sesin bulut hizmetlerine gönderilemediği müşteri görüşmeleri, terapi seansları, hukuki çalışmalar ve yönetim kurulu toplantıları için uygundur. **Ayarlar** bölümünden ses kayıtlarının saklanmasını da kapatabilirsiniz. Yogurt açık kaynaklı olduğu için herkes nasıl çalıştığını inceleyebilir. İnsanları kaydetmeden önce bilgilendirin ve yasaların gerektirdiği durumlarda onaylarını alın. Paylaşım bağlantıları, hasta kayıtları veya mevzuata tabi diğer bilgiler için uygun değildir.

</details>

<details><summary><strong>Ne kadar bellek gerekiyor?</strong></summary>

<br>

> En az 8 GB. Yogurt kurulum sırasında bilgisayarınızı denetler ve rahatça çalıştırabileceği en iyi yazıya dökme ve not alma modellerini seçer. Belleğiniz 16 GB veya üzeriyse Yogurt genellikle daha iyi notlar yazan, daha büyük bir modeli çalıştırabilir. Ekran kartına gerek yok: ekran kartı olmadan Yogurt işlemcide çalışır.

</details>

<details><summary><strong>Elimdeki bir kayıttan not çıkarabilir miyim?</strong></summary>

<br>

> Evet. **Dosya yükle** seçeneğiyle MP3, M4A veya WAV biçiminde bir kayıt ekleyin. Yogurt, canlı toplantılarda olduğu gibi kaydı bilgisayarınızda yazıya döker ve notları hazırlar.

</details>

<details><summary><strong>Tüm toplantılarımı kapsayan sorular sorabilir miyim?</strong></summary>

<br>

> Evet. **Sor** ile tek bir toplantı, bir klasör veya tüm toplantılarınız hakkında “Fiyatlandırma konusunda neye karar verdik?” gibi sorular sorabilirsiniz. Yanıtlarda kaynak toplantıların bağlantıları yer alır ve her şey bilgisayarınızda çalışır.

</details>

<details><summary><strong>Bulut hizmetlerine kıyasla konuşmaları ne kadar doğru yazıya döküyor?</strong></summary>

<br>

> Yogurt, İngilizce ve 24 diğer Avrupa dili için NVIDIA’nın Parakeet modelini, kalan diller için Whisper’ı kullanır. Sonuçların doğruluğu bulut hizmetlerine yakındır. Parakeet’i çalıştıracak kadar hızlı olmayan bilgisayarlarda daha küçük bir Whisper modeli kullanılır. Bu model özellikle İngilizce dışındaki dillerde daha fazla hata yapar. Adların ve sözcüklerin doğru yazılması için bunları özel sözlüğünüze ekleyebilirsiniz.

</details>

<details><summary><strong>Kurulum sırasında ne kadar veri indirilir?</strong></summary>

<br>

> Bilgisayarınıza göre değişir. Yogurt önce konuşmayı yazıya dökmek için gerekenleri kurar, ardından bilgisayarınız için seçilen not alma modellerini indirir. Kurulum tamamlandığında kayıt yapabilirsiniz. Not alma modeli indirildiğinde not çıkarma ve soru sorma da çevrimdışı çalışır.

</details>

<details><summary><strong>Asistan uygulamamı nasıl bağlarım?</strong></summary>

<br>

> **Ayarlar → Yapay zekâ uygulamaları** bölümünde erişimi açın, yardımcı komutu kopyalayın ve asistan uygulamanıza yerel MCP sunucusu olarak ekleyin. Erişim varsayılan olarak kapalıdır. Uygulama toplantılarınızı (takvim etkinliği, katılımcı adları ve e-posta adresleri dâhil), notlarınızı ve konuşma dökümlerinizi okuyabilir ancak değiştiremez. Okuduklarını kendi çevrimiçi modeline gönderebilir. Uygulamanın bundan sonra veri okumasını engellemek için Yogurt’ta erişimi kapatın.

</details>

<details><summary><strong>Diğer uygulamalar MCP üzerinden notlarımı okuyabilir mi?</strong></summary>

<br>

> **Ayarlar → Yapay zekâ uygulamaları** bölümünden açana kadar erişim kapalıdır. Uygulamalar toplantılara (takvim etkinliği, katılımcı adları ve e-posta adresleriyle birlikte), notlara ve konuşma dökümlerine salt okunur erişim kazanır. Mac ve Linux’ta profil klasörünüzde `0600` izinlerine sahip bir soket kullanılır. Bu soketi yalnızca sizin kullanıcı hesabınız açabilir. Windows, her başlatmada rastgele yeni bir ad verilen bir adlandırılmış kanal kullanır. Kanalın adı yalnızca profil klasörünüzde saklanır. Her uygulamaya ayrı bir erişim belirteci verilmediği için erişim açıkken hesabınızla çalışan herhangi bir uygulama bu verileri okuyabilir. Ayarlar bölümünde bağlı uygulamalar kendi bildirdikleri adlarla görünür.

</details>

<details><summary><strong>Yogurt hangi yapay zekâ modellerini kullanıyor?</strong></summary>

<br>

> Yogurt, konuşmayı yazıya dökmek için Parakeet TDT 0.6B v3 (NVIDIA, CC BY 4.0) modelinin desteklediği 25 dilde bu modeli, diğer dillerde ise Whisper’ı kullanır. İkisi de whisper.cpp üzerinden çalışır. Bilgisayarınıza göre Whisper’ın large-v3-turbo sürümü veya daha küçük bir modeli kullanılır. Desteklenen Mac’lerde Apple SpeechAnalyzer siz konuşurken sözcükleri ekrana getirir, kaydedilen dökümü ise Parakeet veya Whisper oluşturur. Toplantı bittikten sonra Yogurt, sherpa-onnx ve ONNX Runtime üzerinden çalışan TitaNet Large (NVIDIA, CC BY 4.0) ile karşı taraftaki konuşmacıları seslerinden ayırt eder. Özetler ve yanıtlar için donanımınıza göre Gemma 4, gpt-oss veya Qwen3 ailelerinden ağırlıkları açık bir model seçilir ve llama.cpp aracılığıyla bilgisayarınızda çalıştırılır. Uygulama Electron kullanır ve hesap gerektirmez.

</details>

<details><summary><strong>Yogurt hangi dilleri destekliyor?</strong></summary>

<br>

> **Konuşulan dil** varsayılan olarak yalnızca İngilizcedir. Diğer diller için **Ayarlar → Kayıt ve notlar → Dil** bölümünden veya kayıttan önce ya da kayıt sırasında notun altındaki **İngilizce** menüsünden **Başka dil** seçeneğini seçin. Başlangıçta **Otomatik** seçilidir ve Yogurt konuşulan dili kendisi algılar. Toplantılarınız hep aynı dildeyse 99 dil içeren listeden o dili seçebilirsiniz. Bir dil seçtiğinizde Yogurt dili tahmin etmeye çalışmaz, böylece dökümde hiçbir satır yanlış algılanan bir dilde yazılmaz.
>
> Otomatik modda siz ve karşı taraf kendi dilinizde konuşabilirsiniz. Toplantı sırasında biri dil değiştirdiğinde Yogurt onu takip eder. Özetler toplantının ana dilinde veya **Ayarlar → Özet dili** bölümünde seçtiğiniz dilde yazılır. Sor bölümündeki yanıtlar sorunuzun dilindedir. Ayarlar’dan uygulama için 32 dil arasından seçim yapabilirsiniz.

</details>

<details><summary><strong>Yogurt hangi görüşme uygulamalarıyla çalışıyor?</strong></summary>

<br>

> Yogurt mikrofonunuzu ve sistem sesini kaydettiği için her uygulamadaki görüşmeleri kaydedebilirsiniz. Yogurt, Zoom, Teams ve Meet görüşmelerini algılar. Mac’te görüşme uygulaması kimin konuştuğunu gösteriyorsa Yogurt, Erişilebilirlik izniyle konuşmacıların adlarını da okuyabilir.

</details>

<details><summary><strong>Yogurt konuşmacı ayrıştırma ve konuşmacı tanıma (speaker diarization ve speaker recognition) yapıyor mu?</strong></summary>

<br>

> Evet, yüz yüze toplantılarda. Bir odayı tek mikrofonla kaydettiğinde Yogurt, toplantıdan sonra kişileri seslerinden ayırt eder (konuşmacı ayrıştırma) ve onları Speaker 1, Speaker 2 diye etiketler. Görüşmelerde senin tarafın ve karşı taraf zaten ayrı kaydedilir, adlar da Zoom, Teams ve Meet’ten gelir; görüşme uygulaması kimin konuştuğunu göstermezse satır “Diğerleri” olarak görünür. Hepsi bilgisayarında yaklaşık 100 MB’lık küçük bir modelle çalışır ve sesler toplantıdan sonra saklanmaz. **Konuşmacıları ayırt et** seçeneğini **Ayarlar**’dan açıp kapatabilirsin.

</details>

<details><summary><strong>Yogurt bir görüşmenin başladığını nasıl anlıyor?</strong></summary>

<br>

> Mikrofonunuzu hangi uygulamaların kullandığını denetler. Tarayıcıdaki görüşmeler için sekme başlığına veya takvimde o saate yakın bir etkinliğin görüşme bağlantısı içerip içermediğine de bakar. Bir görüşme algıladığında kayıt başlatmayı önerir. Kayıt ancak siz seçerseniz başlar.

</details>

<details><summary><strong>Takvimimi nasıl bağlarım?</strong></summary>

<br>

> Mac’te Ayarlar’dan Takvim erişimine izin verin. Yogurt bilgisayarınızdaki takvimleri okur ve hangilerinin gösterileceğini seçmenize olanak tanır. Yogurt’ta bir takvim hesabıyla oturum açmanız gerekmez.

</details>

## Destek

- [Yardım](docs/README.md)
- [Discord](https://yogurt.so/discord)
- [Hata bildirin](https://github.com/FrigadeHQ/yogurt/issues)

## Geliştirme

- [Bilgisayarınızda derleyip çalıştırın](docs/building.md)
- [Katkıda bulunma](CONTRIBUTING.md)

---

[Frigade](https://frigade.com?utm_source=github&utm_medium=readme&utm_campaign=yogurt) tarafından geliştirildi. [MIT lisansı](LICENSE).