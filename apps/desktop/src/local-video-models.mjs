// Pinned GGUF diffusion model, text encoder, and matching Wan 2.2 VAE.
const wan22Weights = [
  {
    flag: '--diffusion-model', file: 'Wan2.2-TI2V-5B-Q4_K_M.gguf',
    source: 'QuantStack/Wan2.2-TI2V-5B-GGUF/resolve/57437632ddd08bdcbd1508c866aa22e126ed51d2',
    bytes: 3433116000, sha256: '95b19697b7f98e65b0a543640e9ca7b4dfec32e2a6e3731e8e10708be52655e2',
  },
  {
    flag: '--t5xxl', file: 'umt5-xxl-encoder-Q4_K_M.gguf',
    source: 'city96/umt5-xxl-encoder-gguf/resolve/b535255bee98c2b0a59ea7c0ae2dcd0c6657b3b7',
    bytes: 3655145312, sha256: '17cf97a5bbbc60a646d6105b832b6f657ce904a8a1ad970e4b59df0c67584a40',
  },
  {
    flag: '--vae', file: 'wan2.2_vae.safetensors',
    source: 'Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/5df3a4a3ed0628002308022198249dbbbd045d09/split_files/vae',
    bytes: 1409400960, sha256: 'e40321bd36b9709991dae2530eb4ac303dd168276980d3e9bc4b6e2b75fed156',
  },
];

const wan21 = 'Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/d6258323e18f14c60d37899da97ca555f3118259/split_files';
const ltx = 'Lightricks/LTX-Video/resolve/8984fa25007f376c1a299016d0957a37a2f797bb';
const hunyuan = 'Comfy-Org/HunyuanVideo_repackaged/resolve/533a43813f01517d9e624f9e824a85bb94094120/split_files';
const t5 = {
  file: 't5xxl_fp8_e4m3fn_scaled.safetensors',
  source: 'Comfy-Org/mochi_preview_repackaged/resolve/ed4b8585dc4d3204397291c35e100884686178d6/split_files/text_encoders',
  bytes: 5157348688, sha256: 'a498f0485dc9536735258018417c3fd7758dc3bccc0a645feaa472b34955557a',
};

export const localVideoModels = [
  { id: 'ltx-video-2b-distilled', name: 'LTX-Video 2B Distilled', kind: 'ltx', text: true, image: true, steps: 8, fps: 24, weights: [
    { file: 'ltxv-2b-0.9.8-distilled-fp8.safetensors', source: ltx, bytes: 4461695684, sha256: 'd6d8fa8ed3a98346787c2503ac80fb5d7cebcf80e356b79a2ba361fbadf97e15' },
    t5,
  ] },
  { id: 'framepack-13b', name: 'FramePack 13B', kind: 'framepack', repos: ['lllyasviel/FramePackI2V_HY'], text: false, image: true, steps: 25, fps: 30, weights: [
    { file: 'FramePackI2V_HY_fp8_e4m3fn.safetensors', source: 'Kijai/HunyuanVideo_comfy/resolve/b0bb3f4f83cbdce6d2c11c6db7d527749ae75c05', bytes: 16331849976, sha256: '42e1a92cd497e6a94ba396f10e7fea016fa84cf626a93f0d55b0beb00a9971b0' },
    { file: 'clip_l.safetensors', source: `${hunyuan}/text_encoders`, bytes: 246144152, sha256: '660c6f5b1abae9dc498ac2d21e1347d2abdb0cf6c0c0c8576cd796491d9a6cdd' },
    { file: 'llava_llama3_fp8_scaled.safetensors', source: `${hunyuan}/text_encoders`, bytes: 9091392483, sha256: '2f0c3ad255c282cead3f078753af37d19099cafcfc8265bbbd511f133e7af250' },
    { file: 'hunyuan_video_vae_bf16.safetensors', source: `${hunyuan}/vae`, bytes: 492984198, sha256: 'e8f8553275406d84ccf22e7a47601650d8f98bdb8aa9ccfdd6506b57a9701aed' },
    { file: 'sigclip_vision_patch14_384.safetensors', source: 'Comfy-Org/sigclip_vision_384/resolve/5421dab31229df19801c8e3af446b5a8bc71a3bc', bytes: 856505640, sha256: '1fee501deabac72f0ed17610307d7131e3e9d1e838d0363aa3c2b97a6e03fb33' },
  ] },
  { id: 'wan-2.1-t2v-1.3b', name: 'Wan 2.1 1.3B', kind: 'wan', repos: ['Wan-AI/Wan2.1-T2V-1.3B', 'Wan-AI/Wan2.1-T2V-1.3B-Diffusers'], text: true, image: false, steps: 20, fps: 16, weights: [
    { flag: '--diffusion-model', file: 'wan2.1_t2v_1.3B_fp16.safetensors', source: `${wan21}/diffusion_models`, bytes: 2838303560, sha256: 'be531024cd9018cb5b48c40cfbb6a6191645b1c792eb8bf4f8c1c6e10f924dc5' },
    wan22Weights[1],
    { flag: '--vae', file: 'wan_2.1_vae.safetensors', source: `${wan21}/vae`, bytes: 253815318, sha256: '2fc39d31359a4b0a64f55876d8ff7fa8d780956ae2cb13463b0223e15148976b' },
  ] },
  { id: 'wan-2.2-ti2v-5b', name: 'Wan 2.2 5B', kind: 'wan', repos: ['Wan-AI/Wan2.2-TI2V-5B'], text: true, image: true, steps: 20, fps: 16, weights: wan22Weights },
  { id: 'ltx-video-13b-distilled', name: 'LTX-Video 13B Distilled', kind: 'ltx', text: true, image: true, steps: 8, fps: 24, weights: [
    { file: 'ltxv-13b-0.9.8-distilled-fp8.safetensors', source: ltx, bytes: 15694280140, sha256: '111a3d07baa17f520e98b571e7916139ae0865c9a24b7534529d6b9e74264db3' },
    t5,
  ] },
];
