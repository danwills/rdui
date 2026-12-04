// Made by lab/fuzz-finds.mjs: Dan's ❤️ loved rules from the rule fuzzer, the Rules menu's "Fuzzer finds" (by id,
// find:<id>, so adding more never moves another rule). Don't edit by hand: rerun it.
import type { RuleDef } from './rule';

export const FUZZ_FINDS: { id: string; rule: RuleDef }[] = /* data */[
 {
  "id": "f7385",
  "rule": {
   "name": "f7385 · gs",
   "description": "Found by the rule fuzzer (f7385). Gray-Scott (spots, worms and mazes, by feed F and kill k). u diffuses faster or slower where u is; v follows its own Mexican-hat neighbourhood (near pull, far push). a patchy medium varies the parameter F; a patchy medium varies the parameter F. Its genes: gs · u gated(u) · v mexhat(v) · hetero(v) · hetero(v).",
   "reagents": [
    "u",
    "v",
    "hz1",
    "hz2"
   ],
   "params": [
    {
     "name": "timestep",
     "value": 1,
     "min": 0,
     "max": 1.5
    },
    {
     "name": "F",
     "value": 0.025443481007205893,
     "min": 0.01,
     "max": 0.07
    },
    {
     "name": "k",
     "value": 0.05896653103238216,
     "min": 0.04,
     "max": 0.07
    },
    {
     "name": "D_u",
     "value": 0.1358182991473385,
     "min": 0.12,
     "max": 0.25
    },
    {
     "name": "dg_u",
     "value": -0.08282026297487155,
     "min": -0.95,
     "max": 0.95
    },
    {
     "name": "hv1",
     "value": 0.18660549823325362,
     "min": 0.1,
     "max": 1.2
    },
    {
     "name": "hv2",
     "value": 0.595252141279746,
     "min": 0.1,
     "max": 1.2
    },
    {
     "name": "D_v",
     "value": 0.03004398575728674,
     "min": 0,
     "max": 0.065
    },
    {
     "name": "mh_v",
     "value": 0.12730597287654946,
     "min": 0.02,
     "max": 0.15
    },
    {
     "name": "mf_v",
     "value": 0.3,
     "min": 0.3,
     "max": 1.2
    }
   ],
   "paintable": [],
   "formula": "float mhn_v = (sample_v(4.37526, 0.0) + sample_v(3.78909, 2.18763) + sample_v(2.18763, 3.78909) + sample_v(2.67908e-16, 4.37526) + sample_v(-2.18763, 3.78909) + sample_v(-3.78909, 2.18763) + sample_v(-4.37526, 5.35815e-16) + sample_v(-3.78909, -2.18763) + sample_v(-2.18763, -3.78909) + sample_v(-8.03723e-16, -4.37526) + sample_v(2.18763, -3.78909) + sample_v(3.78909, -2.18763))/12.0;\nfloat mhf_v = (sample_v(11.7408, 0.0) + sample_v(10.1678, 5.87039) + sample_v(5.87039, 10.1678) + sample_v(7.18915e-16, 11.7408) + sample_v(-5.87039, 10.1678) + sample_v(-10.1678, 5.87039) + sample_v(-11.7408, 1.43783e-15) + sample_v(-10.1678, -5.87039) + sample_v(-5.87039, -10.1678) + sample_v(-2.15675e-15, -11.7408) + sample_v(5.87039, -10.1678) + sample_v(10.1678, -5.87039))/12.0;\ndelta_u = D_u*(1.0 + dg_u*tanh((2.0*u - 1.0)*2.0))*laplacian_u + -u*v*v + ((F*(1.0 + hv2*(hz2 - 0.5)))*(1.0 + hv1*(hz1 - 0.5)))*(1.0 - u);\ndelta_v = D_v*laplacian_v + mh_v*(mhn_v - v - mf_v*(mhf_v - v)) + u*v*v - (((F*(1.0 + hv2*(hz2 - 0.5)))*(1.0 + hv1*(hz1 - 0.5))) + k)*v;\ndelta_hz1 = 0.0;\ndelta_hz2 = 0.0;",
   "rest": [
    1,
    0,
    0.5,
    0.5
   ],
   "seed": [
    null,
    0.25,
    null,
    null
   ],
   "seedNoise": [
    0,
    0,
    0,
    0
   ],
   "initial": [
    {
     "chem": "u",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 1
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "v",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "hz1",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0.5
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "hz2",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0.5
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "hz1",
     "op": "overwrite",
     "fill": {
      "type": "smooth_noise",
      "low": 0,
      "high": 1,
      "size": 64,
      "octaves": 3,
      "roughness": 0.5
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "hz2",
     "op": "overwrite",
     "fill": {
      "type": "smooth_noise",
      "low": 0,
      "high": 1,
      "size": 64,
      "octaves": 3,
      "roughness": 0.5
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "v",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0.25
     },
     "shape": {
      "type": "spots",
      "count": 16,
      "minSize": 3,
      "maxSize": 8,
      "seed": 1
     }
    },
    {
     "chem": "u",
     "op": "add",
     "fill": {
      "type": "white_noise",
      "low": -0.05,
      "high": 0.05
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "v",
     "op": "add",
     "fill": {
      "type": "white_noise",
      "low": -0.010000000000000002,
      "high": 0.010000000000000002
     },
     "shape": {
      "type": "everywhere"
     }
    }
   ],
   "view": {
    "reagent": "u",
    "low": 0.23,
    "high": 0.999,
    "stepsPerFrame": 96,
    "palette": 7,
    "customContrast": 1,
    "customSaturation": 1,
    "customGamma": 1,
    "custom": [
     {
      "on": true,
      "low": 0.23,
      "high": 0.999,
      "power": 1,
      "color": [
       1,
       0,
       0
      ]
     },
     {
      "on": true,
      "low": -0.0281,
      "high": 0.328,
      "power": 1,
      "color": [
       0,
       1,
       1
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     }
    ]
   },
   "size": {
    "width": 256,
    "height": 256
   }
  }
 },
 {
  "id": "f7387",
  "rule": {
   "name": "f7387 · gs",
   "description": "Found by the rule fuzzer (f7387). Gray-Scott (spots, worms and mazes, by feed F and kill k). u diffuses faster or slower where u is; v follows its own Mexican-hat neighbourhood (near pull, far push). a patchy medium varies the parameter F; a patchy medium varies the parameter F. Its genes: gs · u gated(u) · v mexhat(v) · hetero(v) · hetero(v).",
   "reagents": [
    "u",
    "v",
    "hz1",
    "hz2"
   ],
   "params": [
    {
     "name": "timestep",
     "value": 1,
     "min": 0,
     "max": 1.5
    },
    {
     "name": "F",
     "value": 0.022305023599078648,
     "min": 0.01,
     "max": 0.07
    },
    {
     "name": "k",
     "value": 0.05682220387196085,
     "min": 0.04,
     "max": 0.07
    },
    {
     "name": "D_u",
     "value": 0.12,
     "min": 0.12,
     "max": 0.25
    },
    {
     "name": "dg_u",
     "value": -0.044592487978287035,
     "min": -0.95,
     "max": 0.95
    },
    {
     "name": "hv1",
     "value": 0.15271974348966147,
     "min": 0.1,
     "max": 1.2
    },
    {
     "name": "hv2",
     "value": 0.5997424823992066,
     "min": 0.1,
     "max": 1.2
    },
    {
     "name": "D_v",
     "value": 0.03395332721499487,
     "min": 0,
     "max": 0.065
    },
    {
     "name": "mh_v",
     "value": 0.15,
     "min": 0.02,
     "max": 0.15
    },
    {
     "name": "mf_v",
     "value": 0.3007360983577044,
     "min": 0.3,
     "max": 1.2
    }
   ],
   "paintable": [],
   "formula": "float mhn_v = (sample_v(4.37526, 0.0) + sample_v(3.78909, 2.18763) + sample_v(2.18763, 3.78909) + sample_v(2.67908e-16, 4.37526) + sample_v(-2.18763, 3.78909) + sample_v(-3.78909, 2.18763) + sample_v(-4.37526, 5.35815e-16) + sample_v(-3.78909, -2.18763) + sample_v(-2.18763, -3.78909) + sample_v(-8.03723e-16, -4.37526) + sample_v(2.18763, -3.78909) + sample_v(3.78909, -2.18763))/12.0;\nfloat mhf_v = (sample_v(11.7408, 0.0) + sample_v(10.1678, 5.87039) + sample_v(5.87039, 10.1678) + sample_v(7.18915e-16, 11.7408) + sample_v(-5.87039, 10.1678) + sample_v(-10.1678, 5.87039) + sample_v(-11.7408, 1.43783e-15) + sample_v(-10.1678, -5.87039) + sample_v(-5.87039, -10.1678) + sample_v(-2.15675e-15, -11.7408) + sample_v(5.87039, -10.1678) + sample_v(10.1678, -5.87039))/12.0;\ndelta_u = D_u*(1.0 + dg_u*tanh((2.0*u - 1.0)*2.0))*laplacian_u + -u*v*v + ((F*(1.0 + hv2*(hz2 - 0.5)))*(1.0 + hv1*(hz1 - 0.5)))*(1.0 - u);\ndelta_v = D_v*laplacian_v + mh_v*(mhn_v - v - mf_v*(mhf_v - v)) + u*v*v - (((F*(1.0 + hv2*(hz2 - 0.5)))*(1.0 + hv1*(hz1 - 0.5))) + k)*v;\ndelta_hz1 = 0.0;\ndelta_hz2 = 0.0;",
   "rest": [
    1,
    0,
    0.5,
    0.5
   ],
   "seed": [
    null,
    0.25,
    null,
    null
   ],
   "seedNoise": [
    0,
    0,
    0,
    0
   ],
   "initial": [
    {
     "chem": "u",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 1
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "v",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "hz1",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0.5
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "hz2",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0.5
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "hz1",
     "op": "overwrite",
     "fill": {
      "type": "smooth_noise",
      "low": 0,
      "high": 1,
      "size": 64,
      "octaves": 3,
      "roughness": 0.5
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "hz2",
     "op": "overwrite",
     "fill": {
      "type": "smooth_noise",
      "low": 0,
      "high": 1,
      "size": 64,
      "octaves": 3,
      "roughness": 0.5
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "v",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0.25
     },
     "shape": {
      "type": "spots",
      "count": 16,
      "minSize": 3,
      "maxSize": 8,
      "seed": 1
     }
    },
    {
     "chem": "u",
     "op": "add",
     "fill": {
      "type": "white_noise",
      "low": -0.05,
      "high": 0.05
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "v",
     "op": "add",
     "fill": {
      "type": "white_noise",
      "low": -0.010000000000000002,
      "high": 0.010000000000000002
     },
     "shape": {
      "type": "everywhere"
     }
    }
   ],
   "view": {
    "reagent": "u",
    "low": 0.197,
    "high": 0.979,
    "stepsPerFrame": 35,
    "palette": 7,
    "customContrast": 1,
    "customSaturation": 1,
    "customGamma": 1,
    "custom": [
     {
      "on": true,
      "low": 0.197,
      "high": 0.979,
      "power": 1,
      "color": [
       1,
       0,
       0
      ]
     },
     {
      "on": true,
      "low": -0.0318,
      "high": 0.333,
      "power": 1,
      "color": [
       0,
       1,
       1
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     }
    ]
   },
   "size": {
    "width": 256,
    "height": 256
   }
  }
 },
 {
  "id": "f8804",
  "rule": {
   "name": "f8804 · gs",
   "description": "Found by the rule fuzzer (f8804). Gray-Scott (spots, worms and mazes, by feed F and kill k). u diffuses faster or slower where u is; v follows its own Mexican-hat neighbourhood (near pull, far push). a patchy medium varies the parameter F; a patchy medium varies the parameter F. Its genes: gs · u gated(u) · v mexhat(v) · hetero(v) · hetero(v).",
   "reagents": [
    "u",
    "v",
    "hz1",
    "hz2"
   ],
   "params": [
    {
     "name": "timestep",
     "value": 1,
     "min": 0,
     "max": 1.5
    },
    {
     "name": "F",
     "value": 0.027666632552875534,
     "min": 0.01,
     "max": 0.07
    },
    {
     "name": "k",
     "value": 0.05148614253224889,
     "min": 0.04,
     "max": 0.07
    },
    {
     "name": "D_u",
     "value": 0.1251116919169988,
     "min": 0.12,
     "max": 0.25
    },
    {
     "name": "dg_u",
     "value": -0.08282026297487155,
     "min": -0.95,
     "max": 0.95
    },
    {
     "name": "hv1",
     "value": 0.1897267281765282,
     "min": 0.1,
     "max": 1.2
    },
    {
     "name": "hv2",
     "value": 0.6751357269974384,
     "min": 0.1,
     "max": 1.2
    },
    {
     "name": "D_v",
     "value": 0.03471200237802228,
     "min": 0,
     "max": 0.065
    },
    {
     "name": "mh_v",
     "value": 0.12730597287654946,
     "min": 0.02,
     "max": 0.15
    },
    {
     "name": "mf_v",
     "value": 0.3,
     "min": 0.3,
     "max": 1.2
    }
   ],
   "paintable": [],
   "formula": "float mhn_v = (sample_v(4.37526, 0.0) + sample_v(3.78909, 2.18763) + sample_v(2.18763, 3.78909) + sample_v(2.67908e-16, 4.37526) + sample_v(-2.18763, 3.78909) + sample_v(-3.78909, 2.18763) + sample_v(-4.37526, 5.35815e-16) + sample_v(-3.78909, -2.18763) + sample_v(-2.18763, -3.78909) + sample_v(-8.03723e-16, -4.37526) + sample_v(2.18763, -3.78909) + sample_v(3.78909, -2.18763))/12.0;\nfloat mhf_v = (sample_v(11.7408, 0.0) + sample_v(10.1678, 5.87039) + sample_v(5.87039, 10.1678) + sample_v(7.18915e-16, 11.7408) + sample_v(-5.87039, 10.1678) + sample_v(-10.1678, 5.87039) + sample_v(-11.7408, 1.43783e-15) + sample_v(-10.1678, -5.87039) + sample_v(-5.87039, -10.1678) + sample_v(-2.15675e-15, -11.7408) + sample_v(5.87039, -10.1678) + sample_v(10.1678, -5.87039))/12.0;\ndelta_u = D_u*(1.0 + dg_u*tanh((2.0*u - 1.0)*2.0))*laplacian_u + -u*v*v + ((F*(1.0 + hv2*(hz2 - 0.5)))*(1.0 + hv1*(hz1 - 0.5)))*(1.0 - u);\ndelta_v = D_v*laplacian_v + mh_v*(mhn_v - v - mf_v*(mhf_v - v)) + u*v*v - (((F*(1.0 + hv2*(hz2 - 0.5)))*(1.0 + hv1*(hz1 - 0.5))) + k)*v;\ndelta_hz1 = 0.0;\ndelta_hz2 = 0.0;",
   "rest": [
    1,
    0,
    0.5,
    0.5
   ],
   "seed": [
    null,
    0.25,
    null,
    null
   ],
   "seedNoise": [
    0,
    0,
    0,
    0
   ],
   "initial": [
    {
     "chem": "u",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 1
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "v",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "hz1",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0.5
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "hz2",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0.5
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "hz1",
     "op": "overwrite",
     "fill": {
      "type": "smooth_noise",
      "low": 0,
      "high": 1,
      "size": 64,
      "octaves": 3,
      "roughness": 0.5
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "hz2",
     "op": "overwrite",
     "fill": {
      "type": "smooth_noise",
      "low": 0,
      "high": 1,
      "size": 64,
      "octaves": 3,
      "roughness": 0.5
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "v",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0.25
     },
     "shape": {
      "type": "spots",
      "count": 16,
      "minSize": 3,
      "maxSize": 8,
      "seed": 1
     }
    },
    {
     "chem": "u",
     "op": "add",
     "fill": {
      "type": "white_noise",
      "low": -0.05,
      "high": 0.05
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "v",
     "op": "add",
     "fill": {
      "type": "white_noise",
      "low": -0.010000000000000002,
      "high": 0.010000000000000002
     },
     "shape": {
      "type": "everywhere"
     }
    }
   ],
   "view": {
    "reagent": "u",
    "low": 0.193,
    "high": 0.945,
    "stepsPerFrame": 100,
    "palette": 7,
    "customContrast": 1,
    "customSaturation": 1,
    "customGamma": 1,
    "custom": [
     {
      "on": true,
      "low": 0.193,
      "high": 0.945,
      "power": 1,
      "color": [
       1,
       0,
       0
      ]
     },
     {
      "on": true,
      "low": -0.0367,
      "high": 0.378,
      "power": 1,
      "color": [
       0,
       1,
       1
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     }
    ]
   },
   "size": {
    "width": 256,
    "height": 256
   }
  }
 },
 {
  "id": "f9162",
  "rule": {
   "name": "f9162 · smoke",
   "description": "Found by the rule fuzzer (f9162). Smoke (by Cornus Ammonis): a vector field (a, b) turned by its own curl, c its echo. a stays put; b phase-locks with its neighbours (Kuramoto); c diffuses faster or slower where c is. Its genes: smoke · a none · b phase · c gated(c).",
   "reagents": [
    "a",
    "b",
    "c"
   ],
   "params": [
    {
     "name": "timestep",
     "value": 1,
     "min": 0,
     "max": 1.5
    },
    {
     "name": "cs",
     "value": 0.11927236558620806,
     "min": 0.1,
     "max": 0.5
    },
    {
     "name": "ws",
     "value": 0.11672193986484236,
     "min": 0.08,
     "max": 0.2
    },
    {
     "name": "amp",
     "value": 1.01,
     "min": 0.998,
     "max": 1.01
    },
    {
     "name": "sp",
     "value": 0.5038773126577527,
     "min": 0.1,
     "max": 1
    },
    {
     "name": "lps",
     "value": 0.024547321963419,
     "min": 0,
     "max": 0.08
    },
    {
     "name": "lps2",
     "value": 0.03930060073588446,
     "min": -0.12,
     "max": 0.05
    },
    {
     "name": "D_c",
     "value": 0.006764548673192532,
     "min": 0,
     "max": 0.05
    },
    {
     "name": "dg_c",
     "value": 0.763105850043091,
     "min": -0.95,
     "max": 0.95
    },
    {
     "name": "D_b",
     "value": 0.006743684760189619,
     "min": 0,
     "max": 0.025
    },
    {
     "name": "K_b",
     "value": 0.16073000207046856,
     "min": -0.3,
     "max": 0.3
    }
   ],
   "paintable": [],
   "formula": "float s2 = 0.70710678;\nfloat curl = south_a - north_a - east_b + west_b + s2*(south_west_a + south_west_b) + s2*(south_east_a - south_east_b) + s2*(north_west_b - north_west_a) - s2*(north_east_b + north_east_a);\nfloat turn = cs*sign(curl)*pow(abs(curl), sp);\nfloat wds = 2.0 + 4.0*s2;\nfloat wa = west_a + east_a + s2*(north_west_a + north_east_a + south_east_a + south_west_a) - wds*a;\nfloat wb = north_b + south_b + s2*(north_west_b + north_east_b + south_east_b + south_west_b) - wds*b;\nfloat lap_c = (4.0*(north_c + south_c + east_c + west_c) + north_east_c + north_west_c + south_east_c + south_west_c - 20.0*c)/6.0;\nfloat c2 = north_b - south_b - east_a + west_a + s2*(south_west_a - south_west_b) - s2*(south_east_a + south_east_b) + s2*(north_west_a + north_west_b) + s2*(north_east_b - north_east_a);\nfloat mag = sqrt(a*a + b*b);\nfloat th = atan2(b, a + 1e-7);\nfloat ta = amp*a + ws*wa - lps*cos(th)*lap_c + lps2*mag*cos(th)*c2;\nfloat tb = amp*b + ws*wb - lps*sin(th)*lap_c + lps2*mag*sin(th)*c2;\nfloat a2 = clamp(ta*cos(turn) - tb*sin(turn), -1.0, 1.0);\nfloat b2 = clamp(ta*sin(turn) + tb*cos(turn), -1.0, 1.0);\ndelta_a = (a2 - a)/timestep;\ndelta_b = D_b*laplacian_b + K_b*0.63662*(sin(1.5708*(sample_b(1.0, 0.0) - b)) + sin(1.5708*(sample_b(-1.0, 0.0) - b)) + sin(1.5708*(sample_b(0.0, 1.0) - b)) + sin(1.5708*(sample_b(0.0, -1.0) - b))) + (b2 - b)/timestep;\ndelta_c = D_c*(1.0 + dg_c*tanh((2.0*0.166667*(c + 3.0) - 1.0)*2.0))*laplacian_c + (c2 - c)/timestep;",
   "rest": [
    0,
    0,
    0
   ],
   "seed": [
    1,
    null,
    null
   ],
   "seedNoise": [
    0,
    0,
    0
   ],
   "initial": [
    {
     "chem": "a",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "b",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "c",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "a",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 1
     },
     "shape": {
      "type": "spots",
      "count": 16,
      "minSize": 3,
      "maxSize": 8,
      "seed": 1
     }
    },
    {
     "chem": "a",
     "op": "add",
     "fill": {
      "type": "white_noise",
      "low": -0.010000000000000002,
      "high": 0.010000000000000002
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "b",
     "op": "add",
     "fill": {
      "type": "white_noise",
      "low": -0.010000000000000002,
      "high": 0.010000000000000002
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "c",
     "op": "add",
     "fill": {
      "type": "white_noise",
      "low": -0.010000000000000002,
      "high": 0.010000000000000002
     },
     "shape": {
      "type": "everywhere"
     }
    }
   ],
   "view": {
    "reagent": "a",
    "low": -0.714,
    "high": 0.724,
    "stepsPerFrame": 22,
    "palette": 7,
    "customContrast": 1,
    "customSaturation": 1,
    "customGamma": 1,
    "custom": [
     {
      "on": true,
      "low": -0.714,
      "high": 0.724,
      "power": 1,
      "color": [
       1,
       0,
       0
      ]
     },
     {
      "on": true,
      "low": -0.658,
      "high": 0.836,
      "power": 1,
      "color": [
       0,
       0,
       1
      ]
     },
     {
      "on": true,
      "low": -0.415,
      "high": 1.41,
      "power": 1,
      "color": [
       0,
       1,
       0
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     }
    ]
   },
   "size": {
    "width": 256,
    "height": 256
   }
  }
 },
 {
  "id": "f9403",
  "rule": {
   "name": "f9403 · gs",
   "description": "Found by the rule fuzzer (f9403). Gray-Scott (spots, worms and mazes, by feed F and kill k). u diffuses faster or slower where u is; v follows its own Mexican-hat neighbourhood (near pull, far push). a patchy medium varies the parameter F; a patchy medium varies the parameter F. Its genes: gs · u gated(u) · v mexhat(v) · hetero(v) · hetero(v).",
   "reagents": [
    "u",
    "v",
    "hz1",
    "hz2"
   ],
   "params": [
    {
     "name": "timestep",
     "value": 1,
     "min": 0,
     "max": 1.5
    },
    {
     "name": "F",
     "value": 0.02218928680762298,
     "min": 0.01,
     "max": 0.07
    },
    {
     "name": "k",
     "value": 0.05896653103238216,
     "min": 0.04,
     "max": 0.07
    },
    {
     "name": "D_u",
     "value": 0.12624991788926018,
     "min": 0.12,
     "max": 0.25
    },
    {
     "name": "dg_u",
     "value": -0.12463470154632358,
     "min": -0.95,
     "max": 0.95
    },
    {
     "name": "hv1",
     "value": 0.23218463731881023,
     "min": 0.1,
     "max": 1.2
    },
    {
     "name": "hv2",
     "value": 0.5828638873296274,
     "min": 0.1,
     "max": 1.2
    },
    {
     "name": "D_v",
     "value": 0.028879499765333508,
     "min": 0,
     "max": 0.065
    },
    {
     "name": "mh_v",
     "value": 0.105347030972547,
     "min": 0.02,
     "max": 0.15
    },
    {
     "name": "mf_v",
     "value": 0.3,
     "min": 0.3,
     "max": 1.2
    }
   ],
   "paintable": [],
   "formula": "float mhn_v = (sample_v(4.37526, 0.0) + sample_v(3.78909, 2.18763) + sample_v(2.18763, 3.78909) + sample_v(2.67908e-16, 4.37526) + sample_v(-2.18763, 3.78909) + sample_v(-3.78909, 2.18763) + sample_v(-4.37526, 5.35815e-16) + sample_v(-3.78909, -2.18763) + sample_v(-2.18763, -3.78909) + sample_v(-8.03723e-16, -4.37526) + sample_v(2.18763, -3.78909) + sample_v(3.78909, -2.18763))/12.0;\nfloat mhf_v = (sample_v(11.7408, 0.0) + sample_v(10.1678, 5.87039) + sample_v(5.87039, 10.1678) + sample_v(7.18915e-16, 11.7408) + sample_v(-5.87039, 10.1678) + sample_v(-10.1678, 5.87039) + sample_v(-11.7408, 1.43783e-15) + sample_v(-10.1678, -5.87039) + sample_v(-5.87039, -10.1678) + sample_v(-2.15675e-15, -11.7408) + sample_v(5.87039, -10.1678) + sample_v(10.1678, -5.87039))/12.0;\ndelta_u = D_u*(1.0 + dg_u*tanh((2.0*u - 1.0)*2.0))*laplacian_u + -u*v*v + ((F*(1.0 + hv2*(hz2 - 0.5)))*(1.0 + hv1*(hz1 - 0.5)))*(1.0 - u);\ndelta_v = D_v*laplacian_v + mh_v*(mhn_v - v - mf_v*(mhf_v - v)) + u*v*v - (((F*(1.0 + hv2*(hz2 - 0.5)))*(1.0 + hv1*(hz1 - 0.5))) + k)*v;\ndelta_hz1 = 0.0;\ndelta_hz2 = 0.0;",
   "rest": [
    1,
    0,
    0.5,
    0.5
   ],
   "seed": [
    null,
    0.25,
    null,
    null
   ],
   "seedNoise": [
    0,
    0,
    0,
    0
   ],
   "initial": [
    {
     "chem": "u",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 1
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "v",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "hz1",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0.5
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "hz2",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0.5
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "hz1",
     "op": "overwrite",
     "fill": {
      "type": "smooth_noise",
      "low": 0,
      "high": 1,
      "size": 64,
      "octaves": 3,
      "roughness": 0.5
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "hz2",
     "op": "overwrite",
     "fill": {
      "type": "smooth_noise",
      "low": 0,
      "high": 1,
      "size": 64,
      "octaves": 3,
      "roughness": 0.5
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "v",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0.25
     },
     "shape": {
      "type": "spots",
      "count": 16,
      "minSize": 3,
      "maxSize": 8,
      "seed": 1
     }
    },
    {
     "chem": "u",
     "op": "add",
     "fill": {
      "type": "white_noise",
      "low": -0.05,
      "high": 0.05
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "v",
     "op": "add",
     "fill": {
      "type": "white_noise",
      "low": -0.010000000000000002,
      "high": 0.010000000000000002
     },
     "shape": {
      "type": "everywhere"
     }
    }
   ],
   "view": {
    "reagent": "u",
    "low": 0.263,
    "high": 1,
    "stepsPerFrame": 100,
    "palette": 7,
    "customContrast": 1,
    "customSaturation": 1,
    "customGamma": 1,
    "custom": [
     {
      "on": true,
      "low": 0.263,
      "high": 1,
      "power": 1,
      "color": [
       1,
       0,
       0
      ]
     },
     {
      "on": true,
      "low": -0.0205,
      "high": 0.294,
      "power": 1,
      "color": [
       0,
       1,
       1
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     }
    ]
   },
   "size": {
    "width": 256,
    "height": 256
   }
  }
 },
 {
  "id": "f13081",
  "rule": {
   "name": "f13081 · poly in a fluid",
   "description": "Found by the rule fuzzer (f13081). Random quadratic reactions. u diffuses; v reads its own twisted-windmill neighbourhood. All of it carried by a fluid that it stirs: v rising or sinking along the flow, its down turning with it, u spinning it. Its genes: poly · u lap · v windmill(v) · fluid(follow+spin: v, u).",
   "reagents": [
    "u",
    "v",
    "vor"
   ],
   "params": [
    {
     "name": "timestep",
     "value": 1,
     "min": 0,
     "max": 1.5
    },
    {
     "name": "c0_u",
     "value": -0.22929697527428639,
     "min": -1,
     "max": 1
    },
    {
     "name": "c1_u",
     "value": 0.2854662358048927,
     "min": -1,
     "max": 1
    },
    {
     "name": "c0_v",
     "value": 0.8365252264477676,
     "min": -1,
     "max": 1
    },
    {
     "name": "c1_v",
     "value": 0.14930267412343046,
     "min": -1,
     "max": 1
    },
    {
     "name": "gam",
     "value": 0.045312787706487,
     "min": 0.02,
     "max": 0.5
    },
    {
     "name": "cu",
     "value": 0.5475395996807184,
     "min": 0.5,
     "max": 2
    },
    {
     "name": "cv",
     "value": 0.9334940593817379,
     "min": 0.5,
     "max": 2
    },
    {
     "name": "D_u",
     "value": 0.061137254055568475,
     "min": 0.01,
     "max": 0.25
    },
    {
     "name": "D_v",
     "value": 0.11433215424616103,
     "min": 0,
     "max": 0.125
    },
    {
     "name": "wm_v",
     "value": -0.26348452833051733,
     "min": -0.3,
     "max": 0.3
    },
    {
     "name": "fnu",
     "value": 0.23718594536374807,
     "min": 0.05,
     "max": 0.25
    },
    {
     "name": "ffr",
     "value": 0.010062015798262922,
     "min": 0.008,
     "max": 0.05
    },
    {
     "name": "fbo",
     "value": 0.01899453965750463,
     "min": -0.02,
     "max": 0.02
    },
    {
     "name": "fang",
     "value": 1.2253369411869348,
     "min": 0,
     "max": 6.2832
    },
    {
     "name": "fsp",
     "value": 0.0031851487995710782,
     "min": -0.004,
     "max": 0.004
    }
   ],
   "paintable": [],
   "formula": "float wml_v = (sample_v(1.47943, -0.247568) + sample_v(1.76392, -2.42664) + sample_v(-0.663071, -4.45088) + sample_v(-4.7893, -3.61423) + sample_v(0.954115, 1.15744) + sample_v(2.98349, 0.314283) + sample_v(3.52304, -2.79968) + sample_v(0.735366, -5.95477) + sample_v(-0.525314, 1.40501) + sample_v(1.21957, 2.74092) + sample_v(4.18611, 1.6512) + sample_v(5.52466, -2.34054) + sample_v(-1.47943, 0.247568) + sample_v(-1.76392, 2.42664) + sample_v(0.663071, 4.45088) + sample_v(4.7893, 3.61423) + sample_v(-0.954115, -1.15744) + sample_v(-2.98349, -0.314283) + sample_v(-3.52304, 2.79968) + sample_v(-0.735366, 5.95477) + sample_v(0.525314, -1.40501) + sample_v(-1.21957, -2.74092) + sample_v(-4.18611, -1.6512) + sample_v(-5.52466, 2.34054))/24.0;\nfloat vel_x = flow_x_vor;\nfloat vel_y = flow_y_vor;\ndelta_u = D_u*((4.0*(sample_u(1.0, 0.0) + sample_u(-1.0, 0.0) + sample_u(0.0, 1.0) + sample_u(0.0, -1.0)) + sample_u(1.0, 1.0) + sample_u(-1.0, 1.0) + sample_u(1.0, -1.0) + sample_u(-1.0, -1.0) - 20.0*u)/6.0) + gam*(c0_u*1.0 + c1_u*u - cu*u*u*u) + (advect_u(vel_x, vel_y) - u)/timestep;\ndelta_v = D_v*((4.0*(sample_v(1.0, 0.0) + sample_v(-1.0, 0.0) + sample_v(0.0, 1.0) + sample_v(0.0, -1.0)) + sample_v(1.0, 1.0) + sample_v(-1.0, 1.0) + sample_v(1.0, -1.0) + sample_v(-1.0, -1.0) - 20.0*v)/6.0) + wm_v*(wml_v - v) + gam*(c0_v*u*v*v + c1_v*u*u*v - cv*v*v*v) + (advect_v(vel_x, vel_y) - v)/timestep;\ndelta_vor = (advect_vor(vel_x, vel_y) - vor)/timestep + fnu*((4.0*(sample_vor(1.0, 0.0) + sample_vor(-1.0, 0.0) + sample_vor(0.0, 1.0) + sample_vor(0.0, -1.0)) + sample_vor(1.0, 1.0) + sample_vor(-1.0, 1.0) + sample_vor(1.0, -1.0) + sample_vor(-1.0, -1.0) - 20.0*vor)/6.0) - ffr*vor + fbo*0.333333*0.5*((cos(fang)*vel_y + sin(fang)*vel_x)*(east_v - west_v) - (cos(fang)*vel_x - sin(fang)*vel_y)*(north_v - south_v))/(sqrt(vel_x*vel_x + vel_y*vel_y) + 0.02) + fsp*(0.333333*(u + 1.5) - 0.5);",
   "laplacian": "spectral",
   "rest": [
    -0.9751042127609253,
    0,
    -0.10288912057876587
   ],
   "seed": [
    0.8,
    null,
    null
   ],
   "seedNoise": [
    0,
    0,
    0
   ],
   "initial": [
    {
     "chem": "u",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": -0.9751042127609253
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "v",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "vor",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": -0.10288912057876587
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "u",
     "op": "add",
     "fill": {
      "type": "white_noise",
      "low": -0.04875521063804627,
      "high": 0.04875521063804627
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "v",
     "op": "add",
     "fill": {
      "type": "white_noise",
      "low": -0.010000000000000002,
      "high": 0.010000000000000002
     },
     "shape": {
      "type": "everywhere"
     }
    }
   ],
   "view": {
    "reagent": "v",
    "low": -2.7,
    "high": 2.1,
    "stepsPerFrame": 14,
    "palette": 7,
    "customContrast": 1,
    "customSaturation": 1,
    "customGamma": 1,
    "custom": [
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": true,
      "low": -2.7,
      "high": 2.1,
      "power": 1,
      "color": [
       0,
       0.118,
       1
      ]
     },
     {
      "on": true,
      "low": -0.164,
      "high": -0.053,
      "power": 1,
      "color": [
       1,
       0.882,
       0
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     }
    ]
   },
   "size": {
    "width": 256,
    "height": 256
   }
  }
 },
 {
  "id": "f12955",
  "rule": {
   "name": "f12955 · smokedots in a fluid",
   "description": "Found by the rule fuzzer (f12955). Smoke (by Cornus Ammonis) with soliton dots (u, v) it carries and that stir it. a, u and v diffuse; b stays put; c spreads in long jumps (fractional diffusion). b leaves a trail that bends the parameter km. All of it carried by a fluid that it stirs: u rising or sinking (buoyancy), where u’s and a’s slopes cross, a spinning it. Its genes: smokedots · a lap · b none · c frac · u lap · v lap · trail(b) · fluid(buoy+jac+spin: u, a).",
   "reagents": [
    "a",
    "b",
    "c",
    "u",
    "v",
    "tr1",
    "vor"
   ],
   "params": [
    {
     "name": "timestep",
     "value": 1,
     "min": 0,
     "max": 1.5
    },
    {
     "name": "cs",
     "value": 0.10193088779317969,
     "min": 0.1,
     "max": 0.5
    },
    {
     "name": "ws",
     "value": 0.14043060634093685,
     "min": 0.08,
     "max": 0.2
    },
    {
     "name": "amp",
     "value": 1,
     "min": 1,
     "max": 1.01
    },
    {
     "name": "sp",
     "value": 0.8912806883848093,
     "min": 0.1,
     "max": 1
    },
    {
     "name": "lps",
     "value": 0.026104713903817852,
     "min": 0,
     "max": 0.08
    },
    {
     "name": "lps2",
     "value": -0.06828871443905969,
     "min": -0.12,
     "max": 0.05
    },
    {
     "name": "F",
     "value": 0.036421504235071546,
     "min": 0.03,
     "max": 0.04
    },
    {
     "name": "k",
     "value": 0.0615,
     "min": 0.0615,
     "max": 0.065
    },
    {
     "name": "sv",
     "value": 0.3953346073894809,
     "min": -0.6,
     "max": 0.6
    },
    {
     "name": "wv",
     "value": 0.044697914391955265,
     "min": 0,
     "max": 0.4
    },
    {
     "name": "adv",
     "value": 0.4358387745901241,
     "min": -1,
     "max": 1
    },
    {
     "name": "km",
     "value": -0.0013268490571851194,
     "min": -0.012,
     "max": 0.012
    },
    {
     "name": "D_a",
     "value": 0.03912768160266384,
     "min": 0,
     "max": 0.05
    },
    {
     "name": "D_c",
     "value": 0.000788904995453108,
     "min": 0,
     "max": 0.05
    },
    {
     "name": "fa_c",
     "value": 1.3408394477641243,
     "min": 0.3,
     "max": 2
    },
    {
     "name": "D_u",
     "value": 0.2172109609775677,
     "min": 0.15,
     "max": 0.22
    },
    {
     "name": "D_v",
     "value": 0.1017935918808991,
     "min": 0.06,
     "max": 0.11
    },
    {
     "name": "fnu",
     "value": 0.05591219152747081,
     "min": 0.05,
     "max": 0.25
    },
    {
     "name": "ffr",
     "value": 0.05,
     "min": 0.008,
     "max": 0.05
    },
    {
     "name": "fbo",
     "value": -0.02,
     "min": -0.02,
     "max": 0.02
    },
    {
     "name": "fjc",
     "value": 0.1900764163002362,
     "min": -0.3,
     "max": 0.3
    },
    {
     "name": "fsp",
     "value": -0.002483681520186162,
     "min": -0.004,
     "max": 0.004
    },
    {
     "name": "et1",
     "value": 0.04168851180659083,
     "min": 0.002,
     "max": 0.05
    },
    {
     "name": "dt1",
     "value": 0.0025329149136926548,
     "min": 0.0002,
     "max": 0.005
    },
    {
     "name": "Dt1",
     "value": 0.01763737178061607,
     "min": 0,
     "max": 0.02
    },
    {
     "name": "ct1",
     "value": -0.7522790992494164,
     "min": -0.9,
     "max": 0.9
    }
   ],
   "paintable": [],
   "formula": "float s2 = 0.70710678;\nfloat curl = south_a - north_a - east_b + west_b + s2*(south_west_a + south_west_b) + s2*(south_east_a - south_east_b) + s2*(north_west_b - north_west_a) - s2*(north_east_b + north_east_a);\nfloat turn = cs*sign(curl)*pow(abs(curl), sp) + sv*v;\nfloat wds = 2.0 + 4.0*s2;\nfloat wa = west_a + east_a + s2*(north_west_a + north_east_a + south_east_a + south_west_a) - wds*a;\nfloat wb = north_b + south_b + s2*(north_west_b + north_east_b + south_east_b + south_west_b) - wds*b;\nfloat lap_c = (4.0*(north_c + south_c + east_c + west_c) + north_east_c + north_west_c + south_east_c + south_west_c - 20.0*c)/6.0;\nfloat c2 = north_b - south_b - east_a + west_a + s2*(south_west_a - south_west_b) - s2*(south_east_a + south_east_b) + s2*(north_west_a + north_west_b) + s2*(north_east_b - north_east_a);\nfloat mag = sqrt(a*a + b*b);\nfloat th = atan2(b, a + 1e-7);\nfloat keep = 1.0 - wv*v;\nfloat ta = amp*a + ws*wa - lps*cos(th)*lap_c + lps2*mag*cos(th)*c2;\nfloat tb = amp*b + ws*wb - lps*sin(th)*lap_c + lps2*mag*sin(th)*c2;\nfloat a2 = clamp(keep*(ta*cos(turn) - tb*sin(turn)), -1.0, 1.0);\nfloat b2 = clamp(keep*(ta*sin(turn) + tb*cos(turn)), -1.0, 1.0);\nfloat fl_u = a*0.5*(east_u - west_u) + b*0.5*(north_u - south_u);\nfloat fl_v = a*0.5*(east_v - west_v) + b*0.5*(north_v - south_v);\nfloat vel_x = flow_x_vor;\nfloat vel_y = flow_y_vor;\ndelta_a = D_a*((4.0*(sample_a(1.0, 0.0) + sample_a(-1.0, 0.0) + sample_a(0.0, 1.0) + sample_a(0.0, -1.0)) + sample_a(1.0, 1.0) + sample_a(-1.0, 1.0) + sample_a(1.0, -1.0) + sample_a(-1.0, -1.0) - 20.0*a)/6.0) + (a2 - a)/timestep + (advect_a(vel_x, vel_y) - a)/timestep;\ndelta_b = (b2 - b)/timestep + (advect_b(vel_x, vel_y) - b)/timestep;\ndelta_c = D_c*(pow(2.0, -fa_c*0.0)*((sample_c(1.0, 0.0) + sample_c(0.866025, 0.5) + sample_c(0.5, 0.866025) + sample_c(6.12323e-17, 1.0) + sample_c(-0.5, 0.866025) + sample_c(-0.866025, 0.5) + sample_c(-1.0, 1.22465e-16) + sample_c(-0.866025, -0.5) + sample_c(-0.5, -0.866025) + sample_c(-1.83697e-16, -1.0) + sample_c(0.5, -0.866025) + sample_c(0.866025, -0.5))/12.0 - c) + pow(2.0, -fa_c*1.0)*((sample_c(2.0, 0.0) + sample_c(1.73205, 1.0) + sample_c(1.0, 1.73205) + sample_c(1.22465e-16, 2.0) + sample_c(-1.0, 1.73205) + sample_c(-1.73205, 1.0) + sample_c(-2.0, 2.44929e-16) + sample_c(-1.73205, -1.0) + sample_c(-1.0, -1.73205) + sample_c(-3.67394e-16, -2.0) + sample_c(1.0, -1.73205) + sample_c(1.73205, -1.0))/12.0 - c) + pow(2.0, -fa_c*2.0)*((sample_c(4.0, 0.0) + sample_c(3.4641, 2.0) + sample_c(2.0, 3.4641) + sample_c(2.44929e-16, 4.0) + sample_c(-2.0, 3.4641) + sample_c(-3.4641, 2.0) + sample_c(-4.0, 4.89859e-16) + sample_c(-3.4641, -2.0) + sample_c(-2.0, -3.4641) + sample_c(-7.34788e-16, -4.0) + sample_c(2.0, -3.4641) + sample_c(3.4641, -2.0))/12.0 - c) + pow(2.0, -fa_c*3.0)*((sample_c(8.0, 0.0) + sample_c(6.9282, 4.0) + sample_c(4.0, 6.9282) + sample_c(4.89859e-16, 8.0) + sample_c(-4.0, 6.9282) + sample_c(-6.9282, 4.0) + sample_c(-8.0, 9.79717e-16) + sample_c(-6.9282, -4.0) + sample_c(-4.0, -6.9282) + sample_c(-1.46958e-15, -8.0) + sample_c(4.0, -6.9282) + sample_c(6.9282, -4.0))/12.0 - c) + pow(2.0, -fa_c*4.0)*((sample_c(16.0, 0.0) + sample_c(13.8564, 8.0) + sample_c(8.0, 13.8564) + sample_c(9.79717e-16, 16.0) + sample_c(-8.0, 13.8564) + sample_c(-13.8564, 8.0) + sample_c(-16.0, 1.95943e-15) + sample_c(-13.8564, -8.0) + sample_c(-8.0, -13.8564) + sample_c(-2.93915e-15, -16.0) + sample_c(8.0, -13.8564) + sample_c(13.8564, -8.0))/12.0 - c)) + (c2 - c)/timestep + (advect_c(vel_x, vel_y) - c)/timestep;\ndelta_u = D_u*((4.0*(sample_u(1.0, 0.0) + sample_u(-1.0, 0.0) + sample_u(0.0, 1.0) + sample_u(0.0, -1.0)) + sample_u(1.0, 1.0) + sample_u(-1.0, 1.0) + sample_u(1.0, -1.0) + sample_u(-1.0, -1.0) - 20.0*u)/6.0) + -u*v*v + F*(1.0 - u) - adv*fl_u + (advect_u(vel_x, vel_y) - u)/timestep;\ndelta_v = D_v*((4.0*(sample_v(1.0, 0.0) + sample_v(-1.0, 0.0) + sample_v(0.0, 1.0) + sample_v(0.0, -1.0)) + sample_v(1.0, 1.0) + sample_v(-1.0, 1.0) + sample_v(1.0, -1.0) + sample_v(-1.0, -1.0) - 20.0*v)/6.0) + u*v*v - (F + k + (km*(1.0 + ct1*tr1))*mag)*v - adv*fl_v + (advect_v(vel_x, vel_y) - v)/timestep;\ndelta_tr1 = et1*clamp(0.5*(b + 1.0), 0.0, 1.0)*(1.0 - tr1) - dt1*tr1 + Dt1*((4.0*(sample_tr1(1.0, 0.0) + sample_tr1(-1.0, 0.0) + sample_tr1(0.0, 1.0) + sample_tr1(0.0, -1.0)) + sample_tr1(1.0, 1.0) + sample_tr1(-1.0, 1.0) + sample_tr1(1.0, -1.0) + sample_tr1(-1.0, -1.0) - 20.0*tr1)/6.0);\ndelta_vor = (advect_vor(vel_x, vel_y) - vor)/timestep + fnu*((4.0*(sample_vor(1.0, 0.0) + sample_vor(-1.0, 0.0) + sample_vor(0.0, 1.0) + sample_vor(0.0, -1.0)) + sample_vor(1.0, 1.0) + sample_vor(-1.0, 1.0) + sample_vor(1.0, -1.0) + sample_vor(-1.0, -1.0) - 20.0*vor)/6.0) - ffr*vor + fbo*0.5*(east_u - west_u) + fjc*0.5*0.25*((east_u - west_u)*(north_a - south_a) - (north_u - south_u)*(east_a - west_a)) + fsp*(0.5*(a + 1.0) - 0.5);",
   "laplacian": "spectral",
   "rest": [
    0,
    0,
    0,
    1,
    0,
    0.8916489481925964,
    0
   ],
   "seed": [
    1,
    null,
    null,
    null,
    null,
    null,
    null
   ],
   "seedNoise": [
    0,
    0,
    0,
    0,
    0,
    0,
    0
   ],
   "initial": [
    {
     "chem": "a",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "b",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "c",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "u",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 1
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "v",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "tr1",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0.8916489481925964
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "vor",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "a",
     "op": "overwrite",
     "fill": {
      "type": "gradient_noise",
      "low": 0,
      "high": 1,
      "size": 48,
      "octaves": 3,
      "roughness": 0.5
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "a",
     "op": "add",
     "fill": {
      "type": "white_noise",
      "low": -0.010000000000000002,
      "high": 0.010000000000000002
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "b",
     "op": "add",
     "fill": {
      "type": "white_noise",
      "low": -0.010000000000000002,
      "high": 0.010000000000000002
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "c",
     "op": "add",
     "fill": {
      "type": "white_noise",
      "low": -0.010000000000000002,
      "high": 0.010000000000000002
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "u",
     "op": "add",
     "fill": {
      "type": "white_noise",
      "low": -0.05,
      "high": 0.05
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "v",
     "op": "add",
     "fill": {
      "type": "white_noise",
      "low": -0.010000000000000002,
      "high": 0.010000000000000002
     },
     "shape": {
      "type": "everywhere"
     }
    },
    {
     "chem": "v",
     "op": "overwrite",
     "fill": {
      "type": "constant",
      "value": 0.5
     },
     "shape": {
      "type": "spots",
      "count": 24,
      "minSize": 3,
      "maxSize": 6,
      "seed": 2
     }
    }
   ],
   "view": {
    "reagent": "u",
    "low": 0.314,
    "high": 0.869,
    "stepsPerFrame": 17,
    "palette": 7,
    "customContrast": 1,
    "customSaturation": 1,
    "customGamma": 1,
    "custom": [
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": true,
      "low": 0.314,
      "high": 0.869,
      "power": 1,
      "color": [
       1,
       0.596,
       0
      ]
     },
     {
      "on": true,
      "low": 0.00758,
      "high": 0.353,
      "power": 1,
      "color": [
       0.596,
       0,
       1
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": true,
      "low": -0.0326,
      "high": 0.0329,
      "power": 1,
      "color": [
       0,
       1,
       0.596
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     },
     {
      "on": false,
      "low": 0,
      "high": 1,
      "power": 1,
      "color": [
       0.5,
       0.5,
       0.5
      ]
     }
    ]
   },
   "size": {
    "width": 256,
    "height": 256
   }
  }
 }
]/* end */;
