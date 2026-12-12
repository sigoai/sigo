Pod::Spec.new do |s|
  s.name           = 'SigoHardwareKeyboard'
  s.version        = '0.1.0'
  s.summary        = 'Sigo hardware keyboard connection signal'
  s.description    = s.summary
  s.license        = 'UNLICENSED'
  s.author         = 'Sigo'
  s.homepage       = 'https://sigo.sh'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'GameController'

  s.source_files = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
