// Runs FMOD's own SFX Reverb (from the installed game's Unity player) over an impulse, offline, and writes what comes
// out. Built and called by export_mixer.py.
// usage: fmod_reverb <UnityPlayer.dylib> <in.wav> <out.wav> <update blocks> <14 SFX Reverb parameters>
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>

typedef int R;
typedef void *P;

static void *lib;
static void *sym(const char *n) {
  void *p = dlsym(lib, n);
  if (!p) {
    fprintf(stderr, "missing %s\n", n);
    exit(2);
  }
  return p;
}
#define CALL(type, name, ...) \
  do { \
    R r = ((R(*) type)sym(#name))(__VA_ARGS__); \
    if (r) { \
      fprintf(stderr, #name ": FMOD error %d\n", r); \
      exit(3); \
    } \
  } while (0)

int main(int argc, char **argv) {
  if (argc != 19) return 1;
  lib = dlopen(argv[1], RTLD_NOW | RTLD_LOCAL);
  if (!lib) {
    fprintf(stderr, "%s\n", dlerror());
    return 2;
  }
  P sys, group, dsp, sound, channel;
  int blocks = atoi(argv[4]);
  CALL((P *), FMOD_System_Create, &sys);
  CALL((P, int), FMOD_System_SetOutput, sys, 5 /* WAVWRITER_NRT */);
  CALL((P, int), FMOD_System_SetSpeakerMode, sys, 2 /* stereo */);
  CALL((P, int, int, int, int, int), FMOD_System_SetSoftwareFormat, sys, 48000, 5 /* float */, 0, 0, 2);
  CALL((P, unsigned, int), FMOD_System_SetDSPBufferSize, sys, 1024, 4);
  CALL((P, int, int, void *), FMOD_System_Init, sys, 8, 0, argv[3]);
  CALL((P, P *), FMOD_System_GetMasterChannelGroup, sys, &group);
  CALL((P, int, P *), FMOD_System_CreateDSPByType, sys, 17 /* SFXREVERB */, &dsp);
  for (int i = 0; i < 14; i++) CALL((P, int, float), FMOD_DSP_SetParameter, dsp, i, (float)atof(argv[5 + i]));
  CALL((P, P, P *), FMOD_ChannelGroup_AddDSP, group, dsp, NULL);
  CALL((P, const char *, unsigned, void *, P *), FMOD_System_CreateSound, sys, argv[2], 0x8 | 0x40 | 0x4000 | 0x1, NULL, &sound);
  for (int i = 0; i < 8; i++) CALL((P), FMOD_System_Update, sys); // let the reverb settle
  CALL((P, int, P, int, P *), FMOD_System_PlaySound, sys, -1, sound, 0, &channel);
  for (int i = 0; i < blocks; i++) CALL((P), FMOD_System_Update, sys);
  CALL((P), FMOD_System_Release, sys);
  return 0;
}
