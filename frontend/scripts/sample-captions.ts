// Hand-written SAMPLE captions, one set per sample song, themed on its title.
// Used only when there is no Claude key. Always labelled SAMPLE on screen and in exports.
// Rules kept by hand: ≤ 8 words, no hashtags/emoji, POV starts with "POV:", beat = 3–5 words, no lyrics.
import type { CaptionSet } from "./captions.ts";

export const SAMPLE_BY_SONG: Record<string, CaptionSet> = {
  // Inimă de vară: summer heart
  "sample-01": {
    ro: { lyrics: "Vara asta are un singur refren", pov: "POV: e prima zi de vacanță", beat: "Vara începe acum" },
    pl: { lyrics: "To lato ma tylko jeden refren", pov: "POV: pierwszy dzień wakacji nad morzem", beat: "Lato zaczyna się teraz" },
    tr: { lyrics: "Bu yazın tek bir nakaratı var", pov: "POV: tatilin ilk günü, deniz kenarı", beat: "Yaz şimdi başlıyor" },
    bg: { lyrics: "Това лято има само един припев", pov: "POV: първият ден от ваканцията", beat: "Лятото започва сега" },
  },
  // Лятна нощ: summer night
  "sample-02": {
    ro: { lyrics: "Nopțile de vară sună exact așa", pov: "POV: plimbare pe faleză la miezul nopții", beat: "Noaptea abia începe" },
    pl: { lyrics: "Letnie noce brzmią właśnie tak", pov: "POV: spacer brzegiem morza o północy", beat: "Noc dopiero się zaczyna" },
    tr: { lyrics: "Yaz geceleri tam olarak böyle", pov: "POV: gece yarısı sahilde yürüyüş", beat: "Gece daha yeni başlıyor" },
    bg: { lyrics: "Летните нощи звучат точно така", pov: "POV: разходка по плажа в полунощ", beat: "Нощта тепърва започва" },
  },
  // Gece Yarısı: midnight
  "sample-03": {
    ro: { lyrics: "La miezul nopții totul pare posibil", pov: "POV: ultimul tren spre casă, căștile pe urechi", beat: "Miezul nopții, volum maxim" },
    pl: { lyrics: "O północy wszystko wydaje się możliwe", pov: "POV: ostatni autobus, słuchawki w uszach", beat: "Północ, głośniej, mocniej" },
    tr: { lyrics: "Gece yarısı her şey mümkün gibi", pov: "POV: eve son otobüs, kulaklıklar takılı", beat: "Gece yarısı, sesi aç" },
    bg: { lyrics: "В полунощ всичко изглежда възможно", pov: "POV: последният автобус към вкъщи", beat: "Полунощ, по-силно, още" },
  },
  // Noc nad Wisłą: night over the river
  "sample-04": {
    ro: { lyrics: "Orașul doarme, noi încă nu", pov: "POV: luminile orașului se văd în râu", beat: "Orașul e al nostru" },
    pl: { lyrics: "Miasto śpi, a my jeszcze nie", pov: "POV: bulwary nad Wisłą o drugiej w nocy", beat: "Miasto jest nasze" },
    tr: { lyrics: "Şehir uyuyor, biz henüz değil", pov: "POV: şehrin ışıkları nehre yansıyor", beat: "Şehir artık bizim" },
    bg: { lyrics: "Градът спи, а ние още не", pov: "POV: светлините на града в реката", beat: "Градът е наш" },
  },
  // Dansează până dimineață: dance till morning
  "sample-05": {
    ro: { lyrics: "Dimineața mai poate să aștepte puțin", pov: "POV: DJ-ul pune piesa ta preferată", beat: "Dansează până dimineață" },
    pl: { lyrics: "Poranek może jeszcze chwilę poczekać", pov: "POV: DJ puszcza twój ulubiony kawałek", beat: "Tańcz aż do rana" },
    tr: { lyrics: "Sabah biraz daha bekleyebilir", pov: "POV: DJ en sevdiğin şarkıyı çalıyor", beat: "Sabaha kadar dans" },
    bg: { lyrics: "Сутринта може да почака още малко", pov: "POV: диджеят пуска любимата ти песен", beat: "Танцувай до сутринта" },
  },
  // Kalbim Seninle: my heart is with you
  "sample-06": {
    ro: { lyrics: "Piesa pe care o trimiți cuiva drag", pov: "POV: trimiți piesa fără niciun mesaj", beat: "Trimite piesa asta" },
    pl: { lyrics: "Piosenka, którą wysyłasz komuś bliskiemu", pov: "POV: wysyłasz tę piosenkę bez słowa", beat: "Wyślij to komuś bliskiemu" },
    tr: { lyrics: "Sevdiğin birine gönderdiğin o şarkı", pov: "POV: bu şarkıyı tek kelime etmeden gönderiyorsun", beat: "Bunu ona gönder" },
    bg: { lyrics: "Песента, която пращаш на някого специален", pov: "POV: пращаш тази песен без нито дума", beat: "Прати я на някого" },
  },
};
