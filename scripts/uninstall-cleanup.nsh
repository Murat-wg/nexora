; Nexora "Birlikte aç → Nexora" kayıtlarını kaldırır.
; Kullanıcı onayıyla yazılan varsayılan tarayıcı kayıtları da temizlenir;
; Windows UserChoice varsayılanı kaldırıcı tarafından değiştirilmez.
; Kullanıcı başına ve makine genelinde kurulumlar temizlenir.

!macro NEXORA_CLEAN_EXT ROOT EXT
  DeleteRegValue ${ROOT} "Software\Classes\.${EXT}\OpenWithProgids" "Nexora.File"
!macroend

!macro NEXORA_CLEAN_HIVE ROOT
  DeleteRegKey ${ROOT} "Software\Classes\Nexora.File"
  DeleteRegKey ${ROOT} "Software\Classes\Nexora.URL"
  DeleteRegKey ${ROOT} "Software\Classes\nexora"
  DeleteRegKey ${ROOT} "Software\Nexora"
  DeleteRegValue ${ROOT} "Software\RegisteredApplications" "Nexora"

  !insertmacro NEXORA_CLEAN_EXT ${ROOT} exe
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} jpeg
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} jpg
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} png
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} mp3
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} mp4
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} pdf
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} doc
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} docx
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} xls
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} xlsx
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} ppt
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} pptx
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} odt
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} ods
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} odp
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} rtf
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} csv
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} zip
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} jar
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} apk
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} crx
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} tar
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} tgz
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} gz
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} bz2
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} xz
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} 7z
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} rar
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} cab
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} iso
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} arj
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} lzh
  !insertmacro NEXORA_CLEAN_EXT ${ROOT} lha
!macroend

!macro customUnInstall
  !insertmacro NEXORA_CLEAN_HIVE HKCU
  !insertmacro NEXORA_CLEAN_HIVE HKLM
!macroend
