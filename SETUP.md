# C# Study App: setup (ek baar, ~20 min)

App `E:\Personal\Plan\app` me hai. Bina setup ke bhi PC pe chalta hai, par phone pe install
aur Google Drive sync ke liye ye do kaam chahiye:

- **Part A:** app ko GitHub Pages pe rakhna (free, https link milta hai).
- **Part B:** Google me ek free "Client ID" banana, taaki app tumhari Drive me apni file rakh sake.

App sirf apni banayi ek file (`csharp-study-app-data.json`) dekh sakta hai. Tumhari Drive ki
baaki files tak uski pahunch nahi hoti (permission ka naam: `drive.file`).

## Part A: GitHub Pages

1. github.com pe login karo, naya repository banao: naam `csharp-study`, **Public**, bina README ke.
   (Free account me Pages sirf public repo se chalta hai. Isme sirf notes aur quiz hain, koi personal data nahi.)
2. Claude ko bolo "app push kar do". Wo `app` folder ko is repo me push kar dega.
3. Repo me **Settings > Pages**: Source = "Deploy from a branch", Branch = `main`, folder = `/ (root)`, Save.
4. 1-2 min baad link chalega: `https://sudhakar-reposits.github.io/csharp-study/`

## Part B: Google Client ID

Google Cloud Console (console.cloud.google.com) me, usi Google account se jiski Drive use karni hai.
Menu ke naam thode alag dikh sakte hain, Google UI badalta rehta hai.

1. **Naya project:** upar project list > New Project > naam `csharp-study` > Create.
2. **Drive API on karo:** APIs & Services > Library > "Google Drive API" > Enable.
3. **Google Auth Platform (OAuth consent) bharo:**
   - App name `C# Study`, support email = apna email.
   - Audience = **External**.
   - Data Access > Add scopes > `.../auth/drive.file` chuno.
   - Audience > neeche **Test users** > Add users > apna Gmail jodo > Save.
     App **Testing** mode me hi rahega, apne use ke liye yahi kaafi hai. ("Publish app" tab tak band rehta hai
     jab tak Branding page pe home page aur privacy policy link na bharo. Uski zaroorat nahi.)
     Testing mode me Google lagbhag har 7 din me dobara "Allow" maang sakta hai.
4. **Client ID banao:** Clients > Create client > Application type = **Web application**.
   "Authorized JavaScript origins" me ye do jodo (sirf itna, aage koi `/path` nahi):
   - `https://sudhakar-reposits.github.io`
   - `http://localhost:8765`

   Create dabao. Jo **Client ID** mile (`...apps.googleusercontent.com` pe khatam) use copy karo.
   Ye secret nahi hai. "Client secret" ki zaroorat nahi, use kahin mat daalo.
5. **App me daalo:** app kholo > Sync tab > "Google OAuth Client ID" me paste > "Client ID save karo".
   (29 Dec 2026 se Client ID `app\config.js` me likhi hai, isliye ye step ab zaroori nahi.)
6. **Sync karo:** "Sync karo" dabao > Google account chuno > Allow. Pehli baar Drive pe file ban jaayegi.

## Phone pe install

- **Android (Chrome):** link kholo > 3 dots > "Add to Home screen" / "Install app".
- **iPhone (Safari):** link kholo > Share > "Add to Home Screen".
- Phir Sync tab > Client ID paste (agar `config.js` me nahi daala) > "Sync karo".

## Roz ka use

1. Padhai ke baad: Sync tab > jis din tak padha us pe tap > "Sync karo".
2. Doosre device pe: "Sync karo". Wahi din khul jaayenge, progress bhi aa jaayegi.
3. Sync sirf button dabane pe hota hai. Sync na bhi karo to us device pe sab chalta rahega.

## Naya content kaise aata hai

Har naye study material ke saath Claude `app-content` me us din ka unit jodta hai aur
`py app-content\build_content.py` chalata hai. Isse `app\content.json` naya ban jaata hai.

- **GitHub Pages pe push ke baad:** phone pe app kholte hi (internet on) naya content aa jaata hai.
- **Bina push ke:** PC pe app kholo > Sync tab > "content.json chuno" > "Sync karo" > phone pe "Sync karo".

## Dikkat aaye to

- **"Popup block ho gaya":** browser me is site ke popups allow karo, phir Sync dabao.
- **"Error 400: origin_mismatch" / "redirect_uri_mismatch":** Part B step 4 ka origin galat hai. Link ka sirf shuru ka hissa
  (`https://sudhakar-reposits.github.io`) hona chahiye. Badlaav lagne me 5 min lag sakte hain.
- **"Access blocked: app has not completed verification":** app Testing mode me hai aur tumhara email test users me nahi hai.
- **"Google hasn't verified this app" screen:** Testing mode me ye aati hai. **Continue** dabao (app tumhara apna hai).
- **iPhone pe home screen wale app me sign-in na khule:** Safari me link kholke wahan Sync karo.
- **PC pe local chalana:** `py -m http.server 8765 --bind 127.0.0.1 --directory E:\Personal\Plan\app`, phir `http://localhost:8765`.
